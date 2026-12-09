/**
 * New project: name, quota, container defaults, network isolation and access
 * in one form, created in order as the signed-in user.
 *
 * Namespaced objects cannot be dry-run before their namespace exists, so the
 * run is: create the project; dry-run everything else in it; create it in
 * order, stopping at the first failure. If anything after the project fails,
 * the page says what exists and offers to delete the project it just made
 * (by uid, so a project someone else created with that name is never touched).
 */
import { useState } from 'react';
import { CheckCircle2, CircleDashed, FolderPlus, Loader2, Plus, Trash2, XCircle } from 'lucide-react';
import { useDiscovery } from '../hooks/useDiscovery';
import { useCanI } from '../hooks/useCanI';
import { useNavigateTab } from '../hooks/useNavigateTab';
import { useFleetStore } from '../store/fleetStore';
import { k8sFetch } from '../engine/query';
import { assertActiveCluster } from '../engine/pendingCluster';
import { projectPath } from '../engine/navRegistry';
import { emptyProjectForm, planProject, validateProject, type Grant, type NewProjectForm } from '../engine/newProject';
import { createPlan, dryRunPlan, type ObjectResult } from './create/deployRunner';
import { PageHeader } from '../components/primitives/PageHeader';
import { Card } from '../components/primitives/Card';
import { Button } from '../components/primitives/Button';

type Phase = 'edit' | 'running' | 'done' | 'failed';

const input = 'w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200';

function Field({ id, label, value, onChange, error, placeholder }: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string; placeholder?: string }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-slate-400">{label}</label>
      <input id={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} className={input} />
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
}

function StatusIcon({ s }: { s: ObjectResult['status'] | 'pending' }) {
  if (s === 'ok') return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
  if (s === 'fail') return <XCircle className="h-3.5 w-3.5 text-red-400" />;
  if (s === 'unknown') return <CircleDashed className="h-3.5 w-3.5 text-amber-400" />;
  return <CircleDashed className="h-3.5 w-3.5 text-faint" />;
}

export default function NewProjectView() {
  const go = useNavigateTab();
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const { resourceRegistry } = useDiscovery();
  const projectApi = !!resourceRegistry && [...resourceRegistry.values()].some((t) => t.group === 'project.openshift.io' && (t.plural === 'projectrequests' || t.plural === 'projects'));
  const { allowed: canRequest } = useCanI('create', 'project.openshift.io', 'projectrequests', undefined, undefined, { enabled: projectApi });
  const { allowed: canNamespace } = useCanI('create', '', 'namespaces', undefined, undefined, { enabled: !projectApi });
  const canCreate = projectApi ? canRequest : canNamespace;

  const [f, setF] = useState<NewProjectForm>(emptyProjectForm);
  const [phase, setPhase] = useState<Phase>('edit');
  const [results, setResults] = useState<ObjectResult[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [projectUid, setProjectUid] = useState<string | null>(null);
  const [cleanup, setCleanup] = useState<string | null>(null);

  const errors = validateProject(f);
  const valid = Object.keys(errors).length === 0;
  const plan = valid ? planProject(f, { projectApi }) : null;
  const setGrant = (i: number, g: Partial<Grant>) => setF((x) => ({ ...x, access: x.access.map((a, j) => (j === i ? { ...a, ...g } : a)) }));

  const run = async () => {
    if (!plan) return;
    const pinned = clusterId;
    const assert = () => assertActiveCluster(pinned, `Creating project ${f.name}`);
    setPhase('running'); setResults([]); setNote(null); setProjectUid(null); setCleanup(null);

    const first = await createPlan(pinned, [plan.project], assert, setResults);
    if (first.created.length === 0) {
      setNote(first.stoppedBecause ?? 'The project was not created, so nothing else was tried.');
      setPhase('failed');
      return;
    }
    setProjectUid(first.created[0].uid ?? null);
    if (plan.rest.length === 0) { setPhase('done'); return; }

    const checks = await dryRunPlan(pinned, plan.rest);
    const bad = checks.filter((c) => c.status !== 'ok');
    if (bad.length) {
      setResults([...first.results, ...checks]);
      setNote(`The project exists, but ${bad.length} of the other objects would fail, so none of them were created.`);
      setPhase('failed');
      return;
    }
    const rest = await createPlan(pinned, plan.rest, assert, (r) => setResults([...first.results, ...r]));
    if (rest.skipped.length || rest.uncertain.length || rest.stoppedBecause) {
      setNote(rest.stoppedBecause ?? `Stopped at the first failure; ${rest.skipped.length} object${rest.skipped.length === 1 ? ' was' : 's were'} not tried.`);
      setPhase('failed');
      return;
    }
    setPhase('done');
  };

  const deleteProject = async () => {
    if (!projectUid) return;
    setCleanup('Deleting…');
    try {
      const res = await k8sFetch(clusterId, `/api/v1/namespaces/${encodeURIComponent(f.name)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'DeleteOptions', apiVersion: 'v1', preconditions: { uid: projectUid } }),
      });
      setCleanup(res.ok || res.status === 404 ? `Project ${f.name} is being deleted, with everything in it.`
        : res.status === 409 ? `Not deleted: the project named ${f.name} now is not the one this page created.`
          : `Not deleted (HTTP ${res.status}). Delete it from its project page.`);
    } catch (e) {
      setCleanup(`Not deleted: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const planned = plan ? [plan.project, ...plan.rest] : [];
  const resultFor = (i: number) => results[i]?.status ?? 'pending';

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <PageHeader title="New project" subtitle="A namespace for a team: quota, container defaults, network isolation and access, created together" />
      <Card className="grid gap-4 p-4 md:grid-cols-2">
        <Field id="np-name" label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v.trim() })} error={f.name ? errors.name : undefined} placeholder="payments" />
        <Field id="np-display" label="Display name (optional)" value={f.displayName} onChange={(v) => setF({ ...f, displayName: v })} />
        <div className="md:col-span-2"><Field id="np-desc" label="Description (optional)" value={f.description} onChange={(v) => setF({ ...f, description: v })} /></div>

        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-xs font-medium text-slate-300">Quota (optional; blank means no limit)</legend>
          <div className="grid gap-3 md:grid-cols-3">
            <Field id="np-qcpu" label="CPU requests" value={f.quota.cpu} onChange={(v) => setF({ ...f, quota: { ...f.quota, cpu: v.trim() } })} error={errors['quota.cpu']} placeholder="8" />
            <Field id="np-qmem" label="Memory requests" value={f.quota.memory} onChange={(v) => setF({ ...f, quota: { ...f.quota, memory: v.trim() } })} error={errors['quota.memory']} placeholder="16Gi" />
            <Field id="np-qpods" label="Pods" value={f.quota.pods} onChange={(v) => setF({ ...f, quota: { ...f.quota, pods: v.trim() } })} error={errors['quota.pods']} placeholder="50" />
          </div>
        </fieldset>

        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-xs font-medium text-slate-300">Container defaults (optional; used when a container sets none)</legend>
          <div className="grid gap-3 md:grid-cols-4">
            <Field id="np-dcpu" label="CPU request" value={f.limits.cpuRequest} onChange={(v) => setF({ ...f, limits: { ...f.limits, cpuRequest: v.trim() } })} error={errors['limits.cpuRequest']} placeholder="100m" />
            <Field id="np-dmem" label="Memory request" value={f.limits.memRequest} onChange={(v) => setF({ ...f, limits: { ...f.limits, memRequest: v.trim() } })} error={errors['limits.memRequest']} placeholder="128Mi" />
            <Field id="np-lcpu" label="CPU limit" value={f.limits.cpuLimit} onChange={(v) => setF({ ...f, limits: { ...f.limits, cpuLimit: v.trim() } })} error={errors['limits.cpuLimit']} />
            <Field id="np-lmem" label="Memory limit" value={f.limits.memLimit} onChange={(v) => setF({ ...f, limits: { ...f.limits, memLimit: v.trim() } })} error={errors['limits.memLimit']} placeholder="512Mi" />
          </div>
        </fieldset>

        <label className="flex items-start gap-2 text-xs text-slate-300 md:col-span-2">
          <input type="checkbox" checked={f.isolate} onChange={(e) => setF({ ...f, isolate: e.target.checked })} className="mt-0.5" />
          <span>Isolate network traffic: pods accept traffic only from the same project, the OpenShift router (so Routes work) and cluster monitoring. Outbound traffic is not restricted.</span>
        </label>

        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-xs font-medium text-slate-300">Access{projectApi ? ' (you become admin automatically)' : ''}</legend>
          <div className="flex flex-col gap-2">
            {f.access.map((g, i) => (
              <div key={i} className="flex items-start gap-2">
                <select aria-label={`Access ${i + 1} kind`} value={g.subjectKind} onChange={(e) => setGrant(i, { subjectKind: e.target.value as Grant['subjectKind'] })} className={`${input} w-24`}>
                  <option>User</option><option>Group</option>
                </select>
                <div className="flex-1">
                  <input aria-label={`Access ${i + 1} name`} value={g.name} onChange={(e) => setGrant(i, { name: e.target.value.trim() })} className={input} placeholder={g.subjectKind === 'User' ? 'alice@acme.com' : 'payments-devs'} />
                  {errors[`access.${i}`] && g.name && <p className="mt-1 text-xs text-red-400">{errors[`access.${i}`]}</p>}
                </div>
                <select aria-label={`Access ${i + 1} role`} value={g.role} onChange={(e) => setGrant(i, { role: e.target.value as Grant['role'] })} className={`${input} w-24`}>
                  <option value="admin">admin</option><option value="edit">edit</option><option value="view">view</option>
                </select>
                <button type="button" aria-label={`Remove access ${i + 1}`} onClick={() => setF({ ...f, access: f.access.filter((_, j) => j !== i) })} className="p-1 text-faint hover:text-slate-300"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            ))}
            <button type="button" onClick={() => setF({ ...f, access: [...f.access, { subjectKind: 'Group', name: '', role: 'edit' }] })} className="flex w-fit items-center gap-1 text-xs text-blue-300 hover:underline">
              <Plus className="h-3.5 w-3.5" /> Add access
            </button>
          </div>
        </fieldset>
      </Card>

      <Card className="flex flex-col gap-2 p-4">
        <h2 className="text-sm font-semibold text-slate-100">What will be created</h2>
        {!plan ? (
          <p className="text-xs text-faint">{f.name ? 'Fix the fields above to see the plan.' : 'Enter a name to see the plan.'}</p>
        ) : (
          <ol className="flex flex-col gap-1 text-xs">
            {planned.map((o, i) => (
              <li key={`${o.kind}/${o.name}`} className="flex items-start gap-2">
                <StatusIcon s={phase === 'edit' ? 'pending' : resultFor(i)} />
                <span className="text-slate-300">{o.summary}</span>
                {results[i]?.message && results[i].status !== 'ok' && <span className="text-red-300">— {results[i].message}</span>}
              </li>
            ))}
          </ol>
        )}
        <p className="text-[11px] text-faint">The project is created first; then everything else is checked with a dry run and created in order, stopping at the first failure.</p>
        {note && <p role="alert" className="text-xs text-amber-300">{note}</p>}
        {phase === 'failed' && projectUid && !cleanup && (
          <div className="flex items-center gap-2 text-xs">
            <Button size="sm" variant="secondary" onClick={deleteProject}><Trash2 className="h-3.5 w-3.5" /> Delete project {f.name}</Button>
            <span className="text-faint">or keep it and fix the rest from its page.</span>
          </div>
        )}
        {cleanup && <p className="text-xs text-slate-300">{cleanup}</p>}
        <div className="flex justify-end gap-2">
          {phase === 'done' ? (
            <Button size="sm" onClick={() => go(projectPath(f.name), f.name)}>Open project {f.name}</Button>
          ) : (
            <Button size="sm" onClick={run} disabled={!plan || phase === 'running' || !canCreate || phase === 'failed'}
              title={!canCreate ? `You do not have permission to create ${projectApi ? 'projects' : 'namespaces'}` : undefined}>
              {phase === 'running' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />} Create project
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
