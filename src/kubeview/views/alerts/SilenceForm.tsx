import type { Dispatch, SetStateAction } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card } from '../../components/primitives/Card';
import { formatTimestamp } from '../../engine/format';

export interface SilenceMatcher {
  name: string;
  value: string;
  isRegex: boolean;
  /** false for != / !~. Always sent, so editing a negative matcher never turns it positive. */
  isEqual: boolean;
}

export interface SilenceFormData {
  /** Set when editing an existing silence: Alertmanager replaces it. */
  id?: string;
  matchers: SilenceMatcher[];
  startsAt: string;
  endsAt: string;
  createdBy: string;
  comment: string;
}

/** The form that creates, edits or recreates an Alertmanager silence. */
export function SilenceForm({ form, setForm, saving, onClose, onSave }: {
  form: SilenceFormData;
  setForm: Dispatch<SetStateAction<SilenceFormData>>;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  const setDuration = (hours: number) => {
    const now = new Date();
    const end = new Date(now.getTime() + hours * 60 * 60 * 1000);
    setForm((prev) => ({
      ...prev,
      startsAt: now.toISOString(),
      endsAt: end.toISOString(),
    }));
  };

  const addMatcher = () => {
    setForm((prev) => ({
      ...prev,
      matchers: [...prev.matchers, { name: '', value: '', isRegex: false, isEqual: true }],
    }));
  };

  const updateMatcher = (idx: number, field: keyof SilenceMatcher, value: string | boolean) => {
    setForm((prev) => {
      const updated = [...prev.matchers];
      updated[idx] = { ...updated[idx], [field]: value };
      return { ...prev, matchers: updated };
    });
  };

  const removeMatcher = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      matchers: prev.matchers.filter((_, i) => i !== idx),
    }));
  };

  return (
    <Card>
      <div className="px-4 py-4 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-200">{form.id ? 'Edit Silence' : 'New Silence'}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Matchers */}
        <div>
          <label className="block text-xs text-slate-400 mb-2">Matchers</label>
          <div className="space-y-2">
            {form.matchers.map((matcher, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input aria-label={`Matcher ${idx + 1} label name`}
                  type="text"
                  placeholder="Label name"
                  value={matcher.name}
                  onChange={(e) => updateMatcher(idx, 'name', e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs bg-slate-900 border border-slate-700 rounded-sm text-slate-200 placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
                <input aria-label={`Matcher ${idx + 1} value`}
                  type="text"
                  placeholder="Value"
                  value={matcher.value}
                  onChange={(e) => updateMatcher(idx, 'value', e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs bg-slate-900 border border-slate-700 rounded-sm text-slate-200 placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
                <label className="flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap">
                  <input
                    type="checkbox"
                    aria-label={`Not equal (matcher ${idx + 1})`}
                    checked={!matcher.isEqual}
                    onChange={(e) => updateMatcher(idx, 'isEqual', !e.target.checked)}
                    className="rounded-sm border-slate-700"
                  />
                  Not
                </label>
                <label className="flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={matcher.isRegex}
                    onChange={(e) => updateMatcher(idx, 'isRegex', e.target.checked)}
                    className="rounded-sm border-slate-700"
                  />
                  Regex
                </label>
                {form.matchers.length > 1 && (
                  <button
                    onClick={() => removeMatcher(idx)}
                    className="p-1 text-red-400 hover:text-red-300"
                    aria-label="Remove matcher"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
            <button
              onClick={addMatcher}
              className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              Add matcher
            </button>
          </div>
        </div>

        {/* Duration Presets */}
        <div>
          <label className="block text-xs text-slate-400 mb-2">Duration</label>
          <div className="flex flex-wrap gap-2">
            {[
              { label: '1h', hours: 1 },
              { label: '2h', hours: 2 },
              { label: '4h', hours: 4 },
              { label: '8h', hours: 8 },
              { label: '24h', hours: 24 },
              { label: '7d', hours: 168 },
            ].map((preset) => (
              <button
                key={preset.label}
                onClick={() => setDuration(preset.hours)}
                className={cn(
                  'px-3 py-1.5 text-xs rounded-sm border',
                  form.endsAt && Math.abs(new Date(form.endsAt).getTime() - new Date(form.startsAt).getTime() - preset.hours * 60 * 60 * 1000) < 1000
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-600'
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {form.startsAt && form.endsAt && (
            <p className="text-xs text-faint mt-2">
              Ends: {formatTimestamp(form.endsAt)}
            </p>
          )}
        </div>

        {/* Comment */}
        <div>
          <label className="block text-xs text-slate-400 mb-2">Comment (required)</label>
          <textarea aria-label="Comment"
            value={form.comment}
            onChange={(e) => setForm((prev) => ({ ...prev, comment: e.target.value }))}
            placeholder="Explain why this alert is being silenced..."
            rows={3}
            className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-sm text-slate-200 placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {/* Creator */}
        <div>
          <label className="block text-xs text-slate-400 mb-2">Created by</label>
          <input
            type="text"
            value={form.createdBy}
            placeholder="Your username"
            aria-label="Created by"
            onChange={(e) => setForm((prev) => ({ ...prev, createdBy: e.target.value }))}
            className="w-full px-3 py-1.5 text-xs bg-slate-900 border border-slate-700 rounded-sm text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-2 pt-2">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-sm"
          >
            Cancel
          </button>
          <button
            onClick={onSave}
            disabled={saving}
            className="px-4 py-2 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {form.id ? 'Update Silence' : 'Create Silence'}
          </button>
        </div>
      </div>
    </Card>
  );
}
