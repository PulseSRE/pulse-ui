/**
 * A form the agent prepared in chat: what it will open with, and a button
 * that opens it. Opening fills the form; it never submits.
 */
import { FileInput } from 'lucide-react';
import { Button } from '../primitives/Button';
import { useNavigateTab } from '../../hooks/useNavigateTab';
import { PREFILL_FORMS, useFormPrefillStore, type PrefillForm } from '../../engine/formPrefill';
import type { FormPrefillSpec } from '../../engine/agentComponents';

export function AgentFormPrefill({ spec }: { spec: FormPrefillSpec }) {
  const go = useNavigateTab();
  const put = useFormPrefillStore((s) => s.put);
  const target = PREFILL_FORMS[spec.form as PrefillForm];
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3 text-sm">
      <p className="font-medium text-slate-100">{spec.title ?? 'Prepared form'}</p>
      {spec.summary && <p className="mt-0.5 text-xs text-slate-400">{spec.summary}</p>}
      {target ? (
        <>
          <p className="mt-1 text-xs text-faint">Nothing has been created. Review the values in the form, then run its dry run.</p>
          <Button className="mt-2" size="sm" onClick={() => { put({ form: spec.form as PrefillForm, values: spec.values, title: spec.title }); go(target.path, target.label); }}>
            <FileInput className="h-3.5 w-3.5" /> Open in {target.label}
          </Button>
        </>
      ) : (
        <p className="mt-1 text-xs text-amber-300">This console has no form called {spec.form}.</p>
      )}
    </div>
  );
}
