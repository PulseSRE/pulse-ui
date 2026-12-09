/**
 * Compute › Right-size: every Deployment, StatefulSet and DaemonSet container
 * whose CPU or memory request is far from what it used over the last 7 days
 * (p95, Prometheus), with the request that fits and Apply.
 *
 * Apply runs a dry run, then a JSON Patch on the workload guarded by its
 * resourceVersion and the container's name, and rolls the pods. Nothing is
 * shown as "right" when usage could not be read: a failed Prometheus read is
 * an error, and containers without history say "no data" or "too new".
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Scaling } from 'lucide-react';
import { k8sList } from '../../engine/query';
import { queryInstant } from '../../components/metrics/prometheus';
import { RemoteMetricsNotice } from '../../components/metrics/RemoteMetricsNotice';
import { useMetricsAvailable } from '../../hooks/useClusterBase';
import { useFleetStore } from '../../store/fleetStore';
import { useCanI } from '../../hooks/useCanI';
import { useNavigateTab } from '../../hooks/useNavigateTab';
import { useActionDialog } from '../../components/ActionDialog';
import { Card } from '../../components/primitives/Card';
import { Button } from '../../components/primitives/Button';
import { LoadError } from '../../components/primitives/LoadError';
import { sendWrite } from '../../engine/workloadActions';
import { gitopsOwner } from '../../engine/olm';
import { helmOwnerOf } from '../../engine/helmOwnership';
import {
  cpuQuantity, memQuantity, podOwners, rightSize, rightSizePatch, usageByWorkload,
  type RightSizeRow, type UsageSample, type Verdict,
} from '../../engine/rightSize';
import type { K8sResource } from '../../engine/renderers';
import { resourceDetailUrl } from '../../engine/gvr';

export const CPU_P95 = 'max by (namespace, pod, container) (quantile_over_time(0.95, rate(container_cpu_usage_seconds_total{container!="",container!="POD",image!=""}[5m])[7d:30m]))';
export const MEM_P95 = 'max by (namespace, pod, container) (quantile_over_time(0.95, container_memory_working_set_bytes{container!="",container!="POD",image!=""}[7d]))';

const PLURAL: Record<string, string> = { Deployment: 'deployments', StatefulSet: 'statefulsets', DaemonSet: 'daemonsets' };
const ACTIONABLE: Verdict[] = ['under', 'unset', 'over'];
const VERDICT: Record<Verdict, { label: string; cls: string }> = {
  under: { label: 'Under-requested', cls: 'text-red-300' },
  unset: { label: 'No request', cls: 'text-amber-300' },
  over: { label: 'Over-provisioned', cls: 'text-blue-300' },
  ok: { label: 'About right', cls: 'text-emerald-300' },
  no_data: { label: 'No usage data', cls: 'text-faint' },
  too_new: { label: 'Too new to judge', cls: 'text-faint' },
};

function samples(res: Array<{ metric: Record<string, string>; value: number }>): UsageSample[] {
  return res.filter((r) => r.metric.namespace && r.metric.pod && r.metric.container)
    .map((r) => ({ namespace: r.metric.namespace, pod: r.metric.pod, container: r.metric.container, value: Number(r.value) }));
}

const cores = (m: number) => (Math.abs(m) >= 1000 ? `${(m / 1000).toFixed(1)} cores` : `${Math.round(m)}m`);
const gib = (b: number) => (Math.abs(b) >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(b / 1024 ** 2)} MiB`);

export function RightSizeTab() {
  const metricsOk = useMetricsAvailable();
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);

  const q = useQuery({
    queryKey: ['compute', 'right-size', clusterId],
    enabled: metricsOk,
    queryFn: async () => {
      const [deps, sts, dss, pods, rss, cpu, mem] = await Promise.all([
        k8sList<K8sResource>('/apis/apps/v1/deployments', undefined, clusterId),
        k8sList<K8sResource>('/apis/apps/v1/statefulsets', undefined, clusterId),
        k8sList<K8sResource>('/apis/apps/v1/daemonsets', undefined, clusterId),
        k8sList<K8sResource>('/api/v1/pods', undefined, clusterId),
        k8sList<K8sResource>('/apis/apps/v1/replicasets', undefined, clusterId),
        queryInstant(CPU_P95, undefined, clusterId),
        queryInstant(MEM_P95, undefined, clusterId),
      ]);
      const owners = podOwners(pods, rss);
      const workloads = [...deps, ...sts, ...dss].map((w) => ({ ...w, kind: w.kind ?? '' }));
      const byKey = new Map(workloads.map((w) => [`${w.kind}/${w.metadata.namespace}/${w.metadata.name}`, w]));
      const rows = rightSize(workloads, usageByWorkload(samples(cpu as never), owners), usageByWorkload(samples(mem as never), owners));
      return { rows, byKey };
    },
    retry: false,
    staleTime: 5 * 60_000,
  });

  const shown = useMemo(() => {
    const rows = q.data?.rows ?? [];
    const f = filter.trim().toLowerCase();
    return rows.filter((r) => (showAll || ACTIONABLE.includes(r.verdict))
      && (!f || r.namespace.toLowerCase().includes(f) || r.name.toLowerCase().includes(f)));
  }, [q.data, filter, showAll]);

  if (!metricsOk) return <RemoteMetricsNotice what="Usage for right-sizing" />;
  if (q.isError) return <LoadError title="Right-sizing could not be computed" error={q.error} onRetry={() => q.refetch()} />;
  if (q.isLoading || !q.data) return <p className="flex items-center gap-2 p-4 text-sm text-faint"><Loader2 className="h-4 w-4 animate-spin" /> Reading 7 days of usage…</p>;

  const actionable = q.data.rows.filter((r) => ACTIONABLE.includes(r.verdict));
  const freedCpu = actionable.filter((r) => r.verdict === 'over').reduce((a, r) => a + r.savings.cpuMillis, 0);
  const freedMem = actionable.filter((r) => r.verdict === 'over').reduce((a, r) => a + r.savings.memBytes, 0);

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Requests vs 7-day usage</h2>
          <p className="text-xs text-faint">
            {actionable.length === 0 ? 'Every container with usage history is requesting about what it uses.'
              : `${actionable.length} container${actionable.length === 1 ? '' : 's'} to change${freedCpu > 0 || freedMem > 0 ? ` · applying the over-provisioned ones frees ${cores(freedCpu)} and ${gib(freedMem)} of requests` : ''}.`}
            {' '}Proposals are p95 plus 15%.
          </p>
        </div>
        <input aria-label="Filter by namespace or name" placeholder="Filter namespace or name" value={filter} onChange={(e) => setFilter(e.target.value)}
          className="ml-auto w-56 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200" />
        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="text-xs text-faint">{filter ? 'Nothing matches the filter.' : 'Nothing to change.'}</p>
      ) : (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-faint">
              <th className="py-1 font-normal">Workload</th><th className="font-normal">Container</th>
              <th className="font-normal">CPU request (p95)</th><th className="font-normal">Memory request (p95)</th>
              <th className="font-normal">Verdict</th><th />
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 200).map((r) => (
              <Row key={`${r.kind}/${r.namespace}/${r.name}/${r.container}`} row={r}
                workload={q.data!.byKey.get(`${r.kind}/${r.namespace}/${r.name}`)!} onApplied={() => { void q.refetch(); }} />
            ))}
          </tbody>
        </table>
      )}
      {shown.length > 200 && <p className="text-xs text-faint">Showing the first 200 of {shown.length}. Filter to narrow it down.</p>}
    </Card>
  );
}

function change(cur: number | null, prop: number | null, fmt: (n: number) => string, p95: number | null, p95fmt: (n: number) => string) {
  const usage = p95 === null ? '' : ` (${p95fmt(p95)})`;
  if (prop === null) return <span className="text-faint">{cur === null ? 'none' : fmt(cur)}{usage}</span>;
  if (cur === prop) return <span className="text-slate-300">{fmt(cur)}{usage}</span>;
  return <span><span className="text-slate-400">{cur === null ? 'none' : fmt(cur)}</span> → <span className="text-slate-100">{fmt(prop)}</span><span className="text-faint">{usage}</span></span>;
}

function Row({ row, workload, onApplied }: { row: RightSizeRow; workload: K8sResource; onApplied: () => void }) {
  const go = useNavigateTab();
  const { allowed } = useCanI('patch', 'apps', PLURAL[row.kind], row.namespace);
  const { open, dialog } = useActionDialog();
  const actionable = ACTIONABLE.includes(row.verdict);
  const helm = helmOwnerOf(workload);
  const argo = helm ? null : gitopsOwner(workload);

  const apply = () => {
    const diff: Array<[string, string, string]> = [];
    if (row.cpu.proposed !== null && row.cpu.proposed !== row.cpu.current) diff.push(['requests.cpu', row.cpu.current === null ? 'none' : cpuQuantity(row.cpu.current), cpuQuantity(row.cpu.proposed)]);
    if (row.memory.proposed !== null && row.memory.proposed !== row.memory.current) diff.push(['requests.memory', row.memory.current === null ? 'none' : memQuantity(row.memory.current), memQuantity(row.memory.proposed)]);
    if (row.memoryLimit.proposed !== null) diff.push(['limits.memory', row.memoryLimit.current === null ? 'none' : memQuantity(row.memoryLimit.current), memQuantity(row.memoryLimit.proposed)]);
    open({
      title: `Right-size ${row.container} in ${row.kind} ${row.name}?`,
      description: `Sets requests to 7-day p95 plus 15%. ${row.kind === 'DaemonSet' ? 'Pods are replaced node by node' : `A rollout replaces the ${row.replicas} pod${row.replicas === 1 ? '' : 's'}`}. Checked with a dry run first; only applies if the ${row.kind} has not changed since it was read.${helm ? ` It belongs to Helm release ${helm.release}: set these in the release values or the next upgrade reverts them.` : argo ? ` Argo CD application ${argo} tracks it: change it in Git or the next sync reverts it.` : ''}`,
      confirmLabel: 'Apply',
      body: (
        <table className="mt-2 w-full font-mono text-xs">
          <tbody>{diff.map(([f, a, b]) => <tr key={f}><td className="pr-3 text-slate-400">{f}</td><td className="text-red-300">{a}</td><td className="px-2 text-faint">→</td><td className="text-emerald-300">{b}</td></tr>)}</tbody>
        </table>
      ),
      run: async (cid) => {
        await sendWrite(rightSizePatch(workload, row, true), cid);
        return sendWrite(rightSizePatch(workload, row), cid);
      },
      success: `${row.container} in ${row.name} right-sized`,
      successDetail: 'The rollout has started. Usage takes a few days to confirm the new size.',
      onDone: onApplied,
    });
  };

  return (
    <tr className="border-t border-slate-800">
      <td className="py-1.5">
        <button type="button" className="text-left text-blue-300 hover:underline" onClick={() => go(resourceDetailUrl({ apiVersion: 'apps/v1', kind: row.kind, metadata: { name: row.name, namespace: row.namespace } }), row.name)}>
          <span className="text-faint">{row.namespace}/</span>{row.name}
        </button>
        <span className="ml-1 text-faint">{row.kind}</span>
      </td>
      <td className="font-mono text-slate-300">{row.container}</td>
      <td>{change(row.cpu.current, row.cpu.proposed, cpuQuantity, row.cpu.p95 === null ? null : row.cpu.p95 * 1000, (m) => `${Math.round(m)}m`)}</td>
      <td>{change(row.memory.current, row.memory.proposed, memQuantity, row.memory.p95, memQuantity)}</td>
      <td className={VERDICT[row.verdict].cls}>{VERDICT[row.verdict].label}</td>
      <td className="text-right">
        {actionable && (
          <Button size="sm" variant="secondary" onClick={apply} disabled={!allowed} title={allowed ? undefined : `You do not have permission to change ${row.kind}s in ${row.namespace}`}>
            <Scaling className="h-3.5 w-3.5" /> Apply…
          </Button>
        )}
        {dialog}
      </td>
    </tr>
  );
}
