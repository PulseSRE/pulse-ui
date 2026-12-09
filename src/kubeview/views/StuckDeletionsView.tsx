/**
 * Stuck deleting: everything whose deletion started more than five minutes
 * ago and has not finished, with what is holding it and Ask Pulse on each
 * row (the agent's remove_finalizer is confirm-gated; the UI offers no raw
 * "force delete").
 *
 * Each kind is read separately; a kind that cannot be read is listed as
 * "Could not check", so an empty table means every kind was read and nothing
 * is stuck.
 */
import { useQuery } from '@tanstack/react-query';
import { Loader2, MessageSquare, RefreshCw } from 'lucide-react';
import { k8sList } from '../engine/query';
import { useFleetStore } from '../store/fleetStore';
import { useNavigateTab } from '../hooks/useNavigateTab';
import { askPulse } from '../engine/askPulse';
import { describeReadError } from '../engine/readError';
import { STUCK_KINDS, stuckObjects, type StuckRow } from '../engine/stuckDeletion';
import { Card } from '../components/primitives/Card';
import { Button } from '../components/primitives/Button';
import { PageHeader } from '../components/primitives/PageHeader';
import type { K8sResource } from '../engine/renderers';

function age(since: number, now: number): string {
  const m = Math.floor((now - since) / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)} days`;
}

export default function StuckDeletionsView() {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const go = useNavigateTab();
  const q = useQuery({
    queryKey: ['stuck-deleting', clusterId],
    queryFn: async () => {
      const reads = await Promise.allSettled(STUCK_KINDS.map((k) => k8sList<K8sResource>(k.apiPath, undefined, clusterId)));
      const nodes = await k8sList<K8sResource>('/api/v1/nodes', undefined, clusterId).catch(() => [] as K8sResource[]);
      const lists = STUCK_KINDS.map((kind, i) => ({ kind, items: reads[i].status === 'fulfilled' ? reads[i].value : [] }));
      const failed = STUCK_KINDS.flatMap((kind, i) => {
        const r = reads[i];
        return r.status === 'rejected' ? [{ kind: kind.kind, why: describeReadError(r.reason).reason }] : [];
      });
      const pods = lists.find((l) => l.kind.kind === 'Pod')!.items;
      return { rows: stuckObjects(lists, { pods, nodes }), failed, at: Date.now() };
    },
    refetchInterval: 30_000,
    retry: false,
  });

  const ask = (r: StuckRow) => askPulse(
    `${r.kind} ${r.namespace ? `${r.namespace}/` : ''}${r.name} has been deleting for ${age(r.since, Date.now())}. Why is it stuck, and what is safe to do about it?`,
    { kind: r.kind, name: r.name, namespace: r.namespace, gvr: r.gvr },
  );

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
      <PageHeader title="Stuck deleting" subtitle="Objects whose deletion started more than 5 minutes ago and has not finished" />
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <p className="text-xs text-faint">
            {q.data ? `Checked ${STUCK_KINDS.length - q.data.failed.length} of ${STUCK_KINDS.length} kinds at ${new Date(q.data.at).toLocaleTimeString()}. Secrets are not checked: listing them returns their data.` : 'Checking…'}
          </p>
          <Button className="ml-auto" size="sm" variant="secondary" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? 'animate-spin' : ''}`} /> Recheck
          </Button>
        </div>
        {q.data?.failed.map((f) => (
          <p key={f.kind} role="alert" className="text-xs text-amber-300">Could not check {f.kind}s: {f.why}</p>
        ))}
        {q.isLoading || !q.data ? (
          <p className="flex items-center gap-2 text-sm text-faint"><Loader2 className="h-4 w-4 animate-spin" /> Reading…</p>
        ) : q.data.rows.length === 0 ? (
          <p className="text-sm text-slate-300">
            {q.data.failed.length ? 'Nothing stuck among the kinds that could be read.' : 'Nothing is stuck deleting.'}
          </p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-faint">
                <th className="py-1 font-normal">Object</th><th className="font-normal">Deleting for</th>
                <th className="font-normal">Finalizers</th><th className="font-normal">What is holding it</th><th />
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={`${r.kind}/${r.namespace ?? ''}/${r.name}`} className="border-t border-slate-800 align-top">
                  <td className="py-1.5">
                    <button type="button" className="text-left text-blue-300 hover:underline"
                      onClick={() => go(`/r/${r.gvr}/${r.namespace ?? '_'}/${r.name}`, r.name)}>
                      {r.namespace && <span className="text-faint">{r.namespace}/</span>}{r.name}
                    </button>
                    <span className="ml-1 text-faint">{r.kind}</span>
                  </td>
                  <td className="text-slate-300">{age(r.since, q.data!.at)}</td>
                  <td className="font-mono text-slate-400">{r.finalizers.length ? r.finalizers.join(', ') : '—'}</td>
                  <td className="text-slate-300">{r.why}</td>
                  <td className="text-right">
                    <Button size="sm" variant="secondary" onClick={() => ask(r)} aria-label={`Ask Pulse about ${r.name}`}>
                      <MessageSquare className="h-3.5 w-3.5" /> Ask Pulse
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
