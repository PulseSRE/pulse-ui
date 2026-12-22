import { AlertTriangle, XCircle, Clock, VolumeX, ArrowRight, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { resourceDetailUrl } from '../../engine/gvr';
import { alertResource } from '../../engine/alertResource';
import type { PrometheusAlert } from '../../engine/types/incident';
import { describeMinutes, type SilenceSuggestion } from '../../engine/silences';
import { TriageChip, type TriageState } from './AlertTriage';
import { AI_ACCENT } from '../../components/agent/aiTokens';

/** One firing or pending alert. */
export function AlertRow({ item, go, onSilence, triage, suggestion, proposeMinutes, onPropose, onOpenNamespace }: {
  item: { rule: string; group: string; alert: PrometheusAlert; severity: string; description: string; runbookUrl: string; firingDuration: string; isSilenced: boolean; namespace: string };
  go: (path: string, title: string) => void;
  onSilence: (labels: Record<string, string>) => void;
  triage: TriageState;
  suggestion?: SilenceSuggestion;
  proposeMinutes: number;
  onPropose: (sg: SilenceSuggestion) => void;
  onOpenNamespace: (namespace: string, alert: string) => void;
}) {
  const labels = item.alert.labels;
  const resource = alertResource(labels);

  return (
    <div className="px-4 py-3 flex items-start gap-3">
      {item.severity === 'critical' ? <XCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" /> : <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <span className="text-sm font-medium text-slate-200">{item.rule}</span>
          <span className={cn('text-xs px-1.5 py-0.5 rounded-sm', item.severity === 'critical' ? 'bg-red-900/50 text-red-300' : item.severity === 'warning' ? 'bg-amber-900/50 text-amber-300' : 'bg-blue-900/50 text-blue-300')}>{item.severity}</span>
          <span className={cn('text-xs px-1.5 py-0.5 rounded-sm', item.alert.state === 'firing' ? 'bg-red-900/50 text-red-300' : 'bg-blue-900/50 text-blue-300')}>{item.alert.state}</span>
          {item.isSilenced && <span className="text-xs px-1.5 py-0.5 bg-slate-700 text-slate-400 rounded-sm flex items-center gap-1"><VolumeX className="w-2.5 h-2.5" /> silenced</span>}
          {item.firingDuration && <span className="text-xs text-faint flex items-center gap-1"><Clock className="w-2.5 h-2.5" /> {item.firingDuration}</span>}
        </div>

        {resource && (
          <button onClick={() => {
            go(resourceDetailUrl({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: { name: resource.name, namespace: resource.namespace } }), resource.name);
          }} className="flex items-center gap-2 mb-1 text-xs text-blue-400 hover:text-blue-300">
            {resource.kind}/{resource.name}
            {resource.namespace && <span className="px-1.5 py-0.5 bg-slate-800 text-slate-400 rounded-sm">{resource.namespace}</span>}
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
        {!resource && item.namespace && (
          <button onClick={() => onOpenNamespace(item.namespace, item.alert.labels.alertname || item.rule)} className="text-xs text-blue-400 hover:text-blue-300 mb-1 block">
            namespace {item.namespace} · unhealthy pods →
          </button>
        )}

        {item.description && <p className="text-xs text-slate-400 line-clamp-2">{item.description}</p>}

        <div className="mt-1.5">
          <TriageChip labels={item.alert.labels} state={item.alert.state} triage={triage} go={go} />
        </div>

        <div className="flex items-center gap-3 mt-2 text-xs text-faint">
          <span>{item.group}</span>
          {item.runbookUrl && (
            <a href={item.runbookUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="flex items-center gap-1 text-blue-400 hover:text-blue-300">
              <ExternalLink className="w-3 h-3" /> Runbook
            </a>
          )}
        </div>
      </div>

      {suggestion && !item.isSilenced ? (
        <button
          onClick={(e) => { e.stopPropagation(); onPropose(suggestion); }}
          className={cn('px-2.5 py-1.5 text-xs rounded-sm flex items-center gap-1.5 shrink-0', AI_ACCENT.solid)}
          title="Review the silence Pulse proposes for this node"
        >
          <VolumeX className="w-3.5 h-3.5" />
          Pulse proposes {describeMinutes(proposeMinutes)}
        </button>
      ) : (
      <button
        onClick={(e) => { e.stopPropagation(); onSilence(item.alert.labels); }}
        className={cn('px-2.5 py-1.5 text-xs rounded-sm flex items-center gap-1.5 shrink-0 transition-colors',
          item.isSilenced ? 'bg-slate-700 text-slate-400' : 'bg-blue-600 hover:bg-blue-700 text-white')}
        title={item.isSilenced ? 'Already silenced' : 'Silence this alert'}
      >
        <VolumeX className="w-3.5 h-3.5" />
        {item.isSilenced ? 'Silenced' : 'Silence'}
      </button>
      )}
    </div>
  );
}
