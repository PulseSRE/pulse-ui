/**
 * Node page for a sick node: what it is and what is wrong in one line, what
 * fills its disk, which pods use the most (with Evict), its conditions over
 * the last 6 hours, and the kubelet/crio/NetworkManager log.
 *
 * Sources: the node object, the kubelet stats summary through the API
 * server's node proxy, pods on the node, Evicted events, and
 * kube_node_status_condition. A read that fails is shown as failed, never as
 * healthy. The monitor's finding and investigation for the node are shown by
 * the layout's cause card above these sections.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2, LogOut } from 'lucide-react';
import { k8sCreate, k8sFetch, k8sGet, k8sList, sanitizePromQL } from '../../engine/query';
import { PulseError } from '../../engine/errors';
import { queryRange, metricsAvailableFor } from '../../components/metrics/prometheus';
import { RemoteMetricsNotice } from '../../components/metrics/RemoteMetricsNotice';
import { LoadError } from '../../components/primitives/LoadError';
import { Button } from '../../components/primitives/Button';
import { useActionDialog } from '../../components/ActionDialog';
import { useCanI } from '../../hooks/useCanI';
import { useFleetStore } from '../../store/fleetStore';
import { formatBytes, formatRelative } from '../../engine/format';
import { parseCpu } from '../../engine/formatting';
import { quantityToBytes } from '../../engine/workloadActions';
import { listNodePods } from '../../engine/nodeActions';
import {
  conditionBands, diskBreakdown, evictionPlan, looksLikeListing, nodeHeadline, nodeLogPaths, topPods,
  type NodeCondition, type PdbLike, type PodLike, type PodRow, type PodSort, type StatsSummary,
} from '../../engine/nodeHealth';
import type { K8sResource } from '../../engine/renderers';
import { DetailSection } from './MetadataSections';

interface NodeLike extends K8sResource {
  status?: {
    conditions?: NodeCondition[];
    allocatable?: Record<string, string>;
    nodeInfo?: { osImage?: string; kubeletVersion?: string };
  };
}

type Go = (path: string, title: string) => void;

const pct = (a: number, b: number) => `${Math.round((a / b) * 100)}%`;

/** Summary and pods are shared by three sections; one query, one fetch. */
function useNodeStats(name: string) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  return useQuery({
    queryKey: ['detail', 'node-stats', clusterId, name],
    queryFn: async () => {
      const [summary, pods] = await Promise.all([
        k8sGet<StatsSummary>(`/api/v1/nodes/${encodeURIComponent(name)}/proxy/stats/summary`, clusterId),
        listNodePods(name, clusterId) as unknown as Promise<PodLike[]>,
      ]);
      // A proxy or kubelet that answers with something else (an empty list, an
      // error page) is a failed read, not a node with nothing on it.
      if (!summary || typeof summary !== 'object' || typeof (summary as StatsSummary).node !== 'object' || (summary as StatsSummary).node === null) {
        throw new Error('The kubelet returned no node statistics');
      }
      return { summary, pods, at: Date.now() };
    },
    refetchInterval: 30_000,
    retry: false,
  });
}

export function NodeSections({ node, go }: { node: K8sResource; go: Go }) {
  return (
    <>
      <NodeSummarySection node={node as NodeLike} />
      <NodeDiskSection node={node as NodeLike} />
      <NodeTopPodsSection node={node as NodeLike} go={go} />
      <NodeConditionsSection node={node as NodeLike} />
      <NodeLogSection node={node as NodeLike} go={go} />
    </>
  );
}

function NodeSummarySection({ node }: { node: NodeLike }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const name = node.metadata.name;
  const stats = useNodeStats(name);
  const evictions = useQuery({
    queryKey: ['detail', 'node-evictions', clusterId, name],
    queryFn: async () => {
      const events = await k8sList<K8sResource & { source?: { host?: string }; reportingInstance?: string; lastTimestamp?: string; eventTime?: string }>(
        `/api/v1/events?fieldSelector=${encodeURIComponent('reason=Evicted')}`, undefined, clusterId,
      );
      const since = Date.now() - 3_600_000;
      return events.filter((e) => (e.source?.host === name || e.reportingInstance === name)
        && Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? '') >= since).length;
    },
    refetchInterval: 60_000,
    retry: false,
  });

  const labels = node.metadata.labels ?? {};
  const ann = node.metadata.annotations ?? {};
  const roles = Object.keys(labels).filter((l) => l.startsWith('node-role.kubernetes.io/')).map((l) => l.split('/')[1]).filter(Boolean);
  const mcCurrent = ann['machineconfiguration.openshift.io/currentConfig'];
  const mcDesired = ann['machineconfiguration.openshift.io/desiredConfig'];
  const mcState = ann['machineconfiguration.openshift.io/state'];
  const facts = [
    roles.length ? roles.join(', ') : null,
    labels['node.kubernetes.io/instance-type'],
    labels['topology.kubernetes.io/zone'],
    node.status?.nodeInfo?.osImage,
    node.status?.nodeInfo?.kubeletVersion && `kubelet ${node.status.nodeInfo.kubeletVersion}`,
    mcCurrent && mcDesired ? (mcCurrent === mcDesired ? `MachineConfig up to date${mcState && mcState !== 'Done' ? ` (${mcState})` : ''}` : `MachineConfig updating (${mcState ?? 'pending'})`) : null,
  ].filter(Boolean) as string[];

  const head = nodeHeadline(node.status?.conditions ?? []);
  const alloc = node.status?.allocatable ?? {};
  const s = stats.data?.summary;
  const fs = s?.node.fs;
  const memAlloc = alloc.memory ? quantityToBytes(alloc.memory) : NaN;
  const cpuAlloc = alloc.cpu ? parseCpu(alloc.cpu) * 1000 : NaN;
  const podsAlloc = Number(alloc.pods);

  return (
    <DetailSection title="Node health">
      <p className={`text-sm ${head.bad ? 'text-red-300' : 'text-emerald-300'}`}>
        {head.text}{head.since && head.bad ? ` since ${formatRelative(head.since)}` : ''}
      </p>
      {facts.length > 0 && <p className="mt-1 text-[11px] text-faint">{facts.join(' · ')}</p>}
      {stats.isError ? (
        <div className="mt-3"><LoadError title="The kubelet stats summary could not be read" error={stats.error} onRetry={() => stats.refetch()} /></div>
      ) : (
        <dl className="mt-3 grid grid-cols-2 gap-2 text-xs md:grid-cols-4">
          <div><dt className="text-faint">Root disk used</dt><dd className="text-slate-200">{fs?.usedBytes && fs.capacityBytes ? `${formatBytes(fs.usedBytes)} / ${formatBytes(fs.capacityBytes)} · ${pct(fs.usedBytes, fs.capacityBytes)}` : stats.isLoading ? '…' : '—'}</dd></div>
          <div><dt className="text-faint">Evictions (1h)</dt><dd className="text-slate-200">{evictions.isError ? 'Could not check' : evictions.data === undefined ? '…' : `${evictions.data} pod${evictions.data === 1 ? '' : 's'}`}</dd></div>
          <div><dt className="text-faint">Memory · CPU</dt><dd className="text-slate-200">{s?.node.memory?.workingSetBytes && Number.isFinite(memAlloc) && s.node.cpu?.usageNanoCores !== undefined && Number.isFinite(cpuAlloc) ? `${pct(s.node.memory.workingSetBytes, memAlloc)} · ${pct(s.node.cpu.usageNanoCores / 1e6, cpuAlloc)}` : stats.isLoading ? '…' : '—'}</dd></div>
          <div><dt className="text-faint">Pods</dt><dd className="text-slate-200">{stats.data ? `${stats.data.pods.length}${Number.isFinite(podsAlloc) ? ` / ${podsAlloc}` : ''}` : '…'}</dd></div>
        </dl>
      )}
    </DetailSection>
  );
}

function NodeDiskSection({ node }: { node: NodeLike }) {
  const stats = useNodeStats(node.metadata.name);
  if (stats.isError || !stats.data) return null; // the summary section reports the failure
  const d = diskBreakdown(stats.data.summary, stats.data.pods);
  if (!d) return null;
  return (
    <DetailSection title="What fills the disk">
      <p className="mb-2 text-[11px] text-faint">From the kubelet stats summary · {new Date(stats.data.at).toLocaleTimeString()}</p>
      <table className="w-full text-xs">
        <thead><tr className="text-left text-faint"><th className="py-1 font-normal">Kind</th><th className="font-normal">Size</th><th className="font-normal">Biggest</th></tr></thead>
        <tbody>
          {d.rows.map((r) => (
            <tr key={r.kind} className="border-t border-slate-800 align-top">
              <td className="py-1 text-slate-200">{r.label}</td>
              <td className="py-1 text-slate-200">{formatBytes(r.bytes)}</td>
              <td className="py-1 text-slate-400">
                {r.biggest.map((c) => `${c.label} ${formatBytes(c.bytes)}`).join(' · ')}
                {r.note && <span className={r.biggest.length ? 'block text-faint' : 'text-faint'}>{r.note}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DetailSection>
  );
}

function NodeTopPodsSection({ node, go }: { node: NodeLike; go: Go }) {
  const name = node.metadata.name;
  const stats = useNodeStats(name);
  const [sort, setSort] = useState<PodSort>(() => (nodeHeadline(node.status?.conditions ?? []).text.includes('MemoryPressure') ? 'memory' : 'ephemeral'));
  const { open, dialog } = useActionDialog();
  if (stats.isError || !stats.data) return null;
  const rows = topPods(stats.data.summary, stats.data.pods, sort, 8, quantityToBytes);

  const evict = async (r: PodRow) => {
    const pod = stats.data!.pods.find((p) => p.metadata.namespace === r.namespace && p.metadata.name === r.name);
    if (!pod) return;
    const clusterId = useFleetStore.getState().activeClusterId;
    const pdbs = await k8sList<PdbLike>(
      `/apis/policy/v1/namespaces/${r.namespace}/poddisruptionbudgets`, undefined, clusterId,
    ).catch(() => null);
    const plan = evictionPlan(pod, r.emptyDir, pdbs ?? []);
    const path = `/api/v1/namespaces/${r.namespace}/pods/${r.name}/eviction`;
    const body = { apiVersion: 'policy/v1', kind: 'Eviction', metadata: { name: r.name, namespace: r.namespace } };
    open({
      title: `Evict ${r.namespace}/${r.name} from ${name}?`,
      description: `Uses the Eviction API, so PodDisruptionBudgets are honored. ${plan.recreatedBy ? `${plan.recreatedBy} recreates it and the scheduler picks a node.` : 'Nothing owns this pod, so it is not recreated.'}`,
      confirmLabel: 'Evict pod',
      variant: 'warning',
      what: 'The eviction',
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-faint">Data</dt>
          <dd className="text-slate-300">{plan.emptyDirBytes > 0 ? `${formatBytes(plan.emptyDirBytes)} in emptyDir volumes is deleted with the pod.` : 'No disk-backed emptyDir data.'}</dd>
          <dt className="text-faint">Disruption budget</dt>
          <dd className="text-slate-300">{pdbs === null ? 'Could not check' : plan.pdbs.length ? plan.pdbs.join(', ') : 'No PDB covers this pod'}</dd>
          <dt className="text-faint">Undo</dt>
          <dd className="text-slate-300">Not reversible.</dd>
        </dl>
      ),
      run: async (cid) => {
        await k8sCreate(`${path}?dryRun=All`, body, cid);
        try {
          return await k8sCreate(path, body, cid);
        } catch (err) {
          if (err instanceof PulseError && err.statusCode === 429) {
            throw new Error(`A PodDisruptionBudget${plan.pdbs.length ? ` (${plan.pdbs.join(', ')})` : ''} does not allow this eviction right now, so nothing was evicted.`);
          }
          throw err;
        }
      },
      success: `Eviction of ${r.name} accepted`,
      successDetail: plan.recreatedBy ? 'The pod terminates within its grace period; its replacement is scheduled on another node.' : undefined,
      onDone: () => { void stats.refetch(); },
    });
  };

  const tab = (s: PodSort, label: string) => (
    <button type="button" onClick={() => setSort(s)} aria-pressed={sort === s}
      className={`rounded px-2 py-0.5 text-xs ${sort === s ? 'bg-slate-700 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>
  );

  return (
    <DetailSection title={`Top pods on ${name}`} actions={<div className="flex gap-1">{tab('ephemeral', 'Ephemeral storage')}{tab('memory', 'Memory')}{tab('cpu', 'CPU')}</div>}>
      <table className="w-full text-xs">
        <thead><tr className="text-left text-faint"><th className="py-1 font-normal">Pod</th><th className="font-normal">Ephemeral storage</th><th className="font-normal">Memory</th><th className="font-normal">CPU</th><th className="font-normal">Storage limit</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => <PodRowView key={`${r.namespace}/${r.name}`} r={r} go={go} onEvict={() => void evict(r)} />)}
        </tbody>
      </table>
      {dialog}
    </DetailSection>
  );
}

function PodRowView({ r, go, onEvict }: { r: PodRow; go: Go; onEvict: () => void }) {
  const { allowed } = useCanI('create', '', 'pods', r.namespace, 'eviction');
  return (
    <tr className="border-t border-slate-800">
      <td className="py-1">
        <button type="button" className="font-mono text-blue-300 hover:underline" onClick={() => go(`/r/v1~pods/${r.namespace}/${r.name}`, r.name)}>{r.namespace}/{r.name}</button>
      </td>
      <td className="text-slate-200">{r.ephemeral === null ? '—' : formatBytes(r.ephemeral)}</td>
      <td className="text-slate-300">{r.memory === null ? '—' : formatBytes(r.memory)}</td>
      <td className="text-slate-300">{r.cpuMilli === null ? '—' : `${Math.round(r.cpuMilli)}m`}</td>
      <td className={r.storageLimit === null ? 'text-amber-300' : 'text-slate-300'}>{r.storageLimit === null ? 'none set' : formatBytes(r.storageLimit)}</td>
      <td className="text-right">
        <Button size="sm" variant="secondary" onClick={onEvict} disabled={!allowed} title={allowed ? undefined : 'You do not have permission to evict pods in this namespace'}>
          <LogOut className="h-3.5 w-3.5" /> Evict…
        </Button>
      </td>
    </tr>
  );
}

const CONDITIONS = ['Ready', 'DiskPressure', 'MemoryPressure', 'PIDPressure'];

function NodeConditionsSection({ node }: { node: NodeLike }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const remote = !metricsAvailableFor(clusterId);
  const name = node.metadata.name;
  const end = Math.floor(Date.now() / 300_000) * 300;
  const start = end - 6 * 3600;
  const step = 300;
  const q = useQuery({
    queryKey: ['detail', 'node-conditions', clusterId, name, end],
    enabled: !remote,
    queryFn: () => queryRange(`max by (condition) (kube_node_status_condition{node="${sanitizePromQL(name)}",status="true"})`, start, end, step, clusterId),
    retry: false,
  });
  const events = useQuery({
    queryKey: ['detail', 'node-events', clusterId, name],
    queryFn: () => k8sList<K8sResource & { reason?: string; message?: string; type?: string; lastTimestamp?: string; eventTime?: string }>(
      `/api/v1/events?fieldSelector=${encodeURIComponent(`involvedObject.kind=Node,involvedObject.name=${name}`)}`, undefined, clusterId,
    ),
    refetchInterval: 60_000,
    retry: false,
  });

  const current = node.status?.conditions ?? [];
  const bands = q.data ? conditionBands(q.data, step) : null;
  const span = end - start;
  const recent = (events.data ?? [])
    .map((e) => ({ t: Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? ''), e }))
    .filter((x) => Number.isFinite(x.t) && x.t >= start * 1000)
    .sort((a, b) => b.t - a.t)
    .slice(0, 6);

  return (
    <DetailSection title="Conditions, last 6h">
      {remote ? <RemoteMetricsNotice what="Condition history" compact />
        : q.isError ? <LoadError title="Condition history could not be loaded" error={q.error} onRetry={() => q.refetch()} />
        : !bands ? <p className="flex items-center gap-2 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</p>
        : (
          <div className="flex flex-col gap-1">
            {CONDITIONS.map((c) => {
              // Ready is good when True; the pressures are bad when True.
              const good = c === 'Ready';
              const now = current.find((x) => x.type === c);
              return (
                <div key={c} className="flex items-center gap-2 text-xs">
                  <span className="w-28 shrink-0 text-slate-300">{c}</span>
                  <div className={`relative h-3 flex-1 rounded-sm ${good ? 'bg-red-500/40' : 'bg-slate-800'}`} aria-label={`${c} over the last 6 hours`}>
                    {(bands[c] ?? []).map((b, i) => (
                      <span key={i} className={`absolute top-0 h-3 rounded-sm ${good ? 'bg-emerald-600/70' : 'bg-red-500/80'}`}
                        style={{ left: `${((b.from - start) / span) * 100}%`, width: `${Math.max(0.5, ((b.to - b.from + step) / span) * 100)}%` }} />
                    ))}
                  </div>
                  <span className="w-20 shrink-0 text-right text-faint">{now ? now.status : '—'}</span>
                </div>
              );
            })}
            <div className="flex gap-2 text-[10px] text-faint"><span className="w-28 shrink-0" /><div className="flex flex-1 justify-between"><span>{new Date(start * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span>now</span></div><span className="w-20 shrink-0" /></div>
          </div>
        )}
      {current.filter((c) => c.type !== 'Ready' ? c.status === 'True' : c.status !== 'True').map((c) => (
        <p key={c.type} className="mt-2 text-xs text-slate-300">
          {c.type} {c.status}{c.lastTransitionTime ? ` since ${new Date(c.lastTransitionTime).toLocaleTimeString()}` : ''}{c.message ? ` — "${c.message}"` : ''}
        </p>
      ))}
      {events.isError ? <p className="mt-2 text-xs text-amber-300">Node events could not be read.</p> : recent.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs">
          {recent.map(({ t, e }) => (
            <li key={e.metadata.uid ?? `${e.metadata.name}`} className={e.type === 'Warning' ? 'text-amber-200' : 'text-slate-400'}>
              {new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} {e.reason} — {e.message}
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}

const UNITS = ['kubelet', 'crio', 'NetworkManager'];
const RANGES = [{ m: 30, label: 'Last 30 min' }, { m: 120, label: 'Last 2h' }];

function NodeLogSection({ node, go }: { node: NodeLike; go: Go }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const name = node.metadata.name;
  const [unit, setUnit] = useState('kubelet');
  const [minutes, setMinutes] = useState(30);
  const q = useQuery({
    queryKey: ['detail', 'node-log', clusterId, name, unit, minutes],
    queryFn: async () => {
      let lastStatus = 0;
      for (const path of nodeLogPaths(name, unit, minutes)) {
        const res = await k8sFetch(clusterId, path);
        lastStatus = res.status;
        if (!res.ok) continue;
        const text = await res.text();
        if (looksLikeListing(text)) continue;
        return { text, via: path.includes('/logs/journal') ? `journal unit ${unit}.service` : `node log query "${unit}"` };
      }
      throw new Error(lastStatus === 403 ? 'You do not have permission to read node logs (nodes/proxy)' : `The kubelet did not return a filtered log (HTTP ${lastStatus})`);
    },
    retry: false,
    staleTime: 30_000,
  });
  const lines = q.data ? q.data.text.trimEnd().split('\n').slice(-200) : [];
  const select = 'rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-xs text-slate-200';
  return (
    <DetailSection
      title="Node log"
      actions={<Button size="sm" variant="secondary" onClick={() => go(`/node-logs/${name}`, `${name} (Logs)`)}>Open full node logs</Button>}
    >
      <div className="mb-2 flex items-center gap-2 text-xs">
        <label className="flex items-center gap-1 text-faint">Unit
          <select className={select} value={unit} onChange={(e) => setUnit(e.target.value)}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
        </label>
        <label className="flex items-center gap-1 text-faint">Time range
          <select className={select} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{RANGES.map((r) => <option key={r.m} value={r.m}>{r.label}</option>)}</select>
        </label>
      </div>
      {q.isError ? (
        <p className="text-xs text-amber-300">{(q.error as Error).message}. Open full node logs, or use Debug shell and run journalctl -u {unit}.</p>
      ) : q.isLoading ? (
        <p className="flex items-center gap-2 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" /> Reading the {unit} log…</p>
      ) : (
        <>
          <p className="mb-1 text-[11px] text-faint">Read through the kubelet log API ({q.data!.via}){lines.length === 200 ? ' · last 200 lines' : ''}</p>
          {lines.length === 0 || (lines.length === 1 && !lines[0]) ? <p className="text-xs text-faint">No {unit} entries in this range.</p> : (
            <pre className="max-h-72 overflow-auto rounded bg-slate-950 p-2 font-mono text-[11px] leading-snug text-slate-300">{lines.join('\n')}</pre>
          )}
        </>
      )}
    </DetailSection>
  );
}
