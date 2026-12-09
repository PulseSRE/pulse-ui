/**
 * Alerts › Routing: where alerts go, read from the running Alertmanager
 * configuration. The route tree, each receiver's integrations (credentials
 * masked), and a "which receiver gets this alert?" check that follows
 * Alertmanager's matching rules. Read-only: routing is changed in the
 * alertmanager-main Secret or AlertmanagerConfig resources.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { readAlertmanager } from '../../engine/silences';
import { parseLabels, parseRoutingConfig, routeAlert, type Matcher, type RouteNode } from '../../engine/alertRouting';
import { Card } from '../../components/primitives/Card';
import { LoadError } from '../../components/primitives/LoadError';

const op = (m: Matcher) => `${m.name}${m.op}${m.op.includes('~') ? `"${m.value}"` : m.value}`;
const key = (n: RouteNode) => n.path.join('.') || 'root';

function Route({ n, hit, depth }: { n: RouteNode; hit: Set<string>; depth: number }) {
  const on = hit.has(key(n));
  return (
    <li>
      <div className={`flex flex-wrap items-center gap-1.5 rounded px-2 py-1 text-xs ${on ? 'bg-emerald-950/60 ring-1 ring-emerald-700' : ''}`} style={{ marginLeft: depth * 16 }}
        data-route={key(n)} aria-current={on ? 'true' : undefined}>
        <span className="text-faint">{depth === 0 ? 'root' : '↳'}</span>
        {n.matchers.length === 0 && depth > 0 ? <span className="text-faint">every alert</span>
          : n.matchers.map((m) => <code key={op(m)} className="rounded bg-slate-800 px-1 text-slate-200">{op(m)}</code>)}
        <span className="text-faint">→</span>
        <span className="font-medium text-slate-100">{n.receiver || '(none)'}</span>
        {n.continue && <span className="rounded border border-blue-800 px-1 text-[10px] text-blue-300" title="Later sibling routes are checked too">continue</span>}
        {n.groupBy.length > 0 && <span className="text-[11px] text-faint">grouped by {n.groupBy.join(', ')}</span>}
        {n.timing.repeatInterval && <span className="text-[11px] text-faint">repeats {n.timing.repeatInterval}</span>}
        {n.muteTimeIntervals.length > 0 && <span className="text-[11px] text-amber-300">muted during {n.muteTimeIntervals.join(', ')}</span>}
        {n.activeTimeIntervals.length > 0 && <span className="text-[11px] text-amber-300">only during {n.activeTimeIntervals.join(', ')}</span>}
      </div>
      {n.routes.length > 0 && <ul>{n.routes.map((c) => <Route key={key(c)} n={c} hit={hit} depth={depth + 1} />)}</ul>}
    </li>
  );
}

export function RoutingTab() {
  const q = useQuery({
    queryKey: ['alerts', 'routing'],
    queryFn: async () => {
      const status = await readAlertmanager<{ config?: { original?: string } }>('status');
      if (!status.config?.original) throw new Error('Alertmanager did not return its configuration');
      return parseRoutingConfig(status.config.original);
    },
    retry: false,
    staleTime: 60_000,
  });
  const [labels, setLabels] = useState('');
  const result = useMemo(() => {
    const parsed = parseLabels(labels);
    return q.data && Object.keys(parsed).length ? routeAlert(q.data.route, parsed) : null;
  }, [q.data, labels]);
  const hit = new Set((result ?? []).map(key));

  if (q.isError) return <LoadError title="The routing configuration could not be read from Alertmanager" error={q.error} onRetry={() => q.refetch()} />;
  if (q.isLoading || !q.data) return <p className="flex items-center gap-2 p-4 text-sm text-faint"><Loader2 className="h-4 w-4 animate-spin" /> Reading the Alertmanager configuration…</p>;
  const { route, receivers, inhibitRules } = q.data;
  const unused = receivers.filter((r) => r.integrations.length === 0).map((r) => r.name);

  return (
    <div className="flex flex-col gap-3">
      <Card className="p-4">
        <h2 className="text-sm font-semibold text-slate-100">Which receiver gets this alert?</h2>
        <label htmlFor="route-labels" className="mt-1 block text-xs text-faint">Labels, as name=value separated by commas or lines</label>
        <textarea id="route-labels" rows={2} value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="alertname=KubePodCrashLooping, severity=warning, namespace=payments"
          className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 font-mono text-xs text-slate-200" />
        {result && (
          <p role="status" className="mt-2 text-xs text-slate-200">
            Goes to {result.map((r, i) => (
              <span key={key(r)}>{i > 0 && (i === result.length - 1 ? ' and ' : ', ')}<span className="font-medium text-emerald-300">{r.receiver || '(none)'}</span></span>
            ))}
            {result.some((r) => receivers.find((x) => x.name === r.receiver)?.integrations.length === 0) && <span className="text-amber-300"> — a receiver with no integrations, so nobody is notified</span>}
            . Inhibition and silences can still stop it.
          </p>
        )}
      </Card>

      <Card className="p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-100">Route tree</h2>
        <ul aria-label="Route tree"><Route n={route} hit={hit} depth={0} /></ul>
        <p className="mt-2 text-[11px] text-faint">Routes are checked in order; the first that matches takes the alert unless it says continue. {inhibitRules} inhibition rule{inhibitRules === 1 ? '' : 's'}.</p>
      </Card>

      <Card className="p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-100">Receivers</h2>
        <table className="w-full text-xs">
          <tbody>
            {receivers.map((r) => (
              <tr key={r.name} className="border-t border-slate-800 align-top first:border-t-0">
                <td className="py-1 pr-3 font-medium text-slate-200">{r.name}</td>
                <td className="py-1 text-slate-400">
                  {r.integrations.length === 0 ? <span className="text-amber-300">No integrations: alerts sent here notify nobody</span>
                    : r.integrations.map((i, n) => <div key={n}>{i.type} · {i.target}{i.sendResolved ? ' · resolved too' : ''}</div>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {unused.length > 0 && <p className="mt-2 text-[11px] text-faint">Credentials and webhook paths are never shown.</p>}
        <p className="mt-2 text-[11px] text-faint">Read-only. Change routing in the alertmanager-main Secret in openshift-monitoring, or with AlertmanagerConfig resources for user workloads.</p>
      </Card>
    </div>
  );
}
