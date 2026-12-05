/**
 * Route page: where a request stops (DNS → router → admitted → Service →
 * endpoints → pods), the router's traffic for this route, its TLS, and what
 * changed. When the chain breaks on a Service/pod port mismatch the pods
 * agree on, it offers the one-field Service fix behind a dry run and confirm.
 *
 * Everything here is a read the user's own token makes. A read the user may
 * not make shows that hop as "Could not check" with the reason.
 */
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, HelpCircle, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { k8sGet, k8sList, k8sPatch, sanitizePromQL } from '../../engine/query';
import { PulseError } from '../../engine/errors';
import { queryInstant, queryRange, metricsAvailableFor, seriesToDataPoints } from '../../components/metrics/prometheus';
import { MetricsChart } from '../../components/metrics/MetricsChart';
import { RemoteMetricsNotice } from '../../components/metrics/RemoteMetricsNotice';
import { LoadError } from '../../components/primitives/LoadError';
import { Button } from '../../components/primitives/Button';
import { useActionDialog } from '../../components/ActionDialog';
import { useCanI } from '../../hooks/useCanI';
import { useFleetStore } from '../../store/fleetStore';
import { CHART_COLORS } from '../../engine/colors';
import { certNotAfterFromSecretData } from '../../engine/certExpiry';
import { formatClock } from '../../engine/format';
import {
  computeReachability, targetPortPatch,
  type EndpointSliceLike, type Hop, type IngressControllerLike, type PodLike, type Read, type RouteLike, type ServiceLike,
} from '../../engine/routeReachability';
import type { K8sResource } from '../../engine/renderers';
import { DetailSection } from './MetadataSections';
import { ChangesCard } from './ChangesCard';

type Go = (path: string, title: string) => void;

const ROUTER_LABEL = 'ingresscontroller.operator.openshift.io/deployment-ingresscontroller';
const JSON_PATCH = 'application/json-patch+json';

function reason(err: unknown): string {
  if (err instanceof PulseError) {
    if (err.statusCode === 403) return 'your user cannot read this';
    return err.message || err.userMessage;
  }
  return err instanceof Error ? err.message : String(err);
}

async function read<T>(fn: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, reason: reason(err) };
  }
}

interface RouteSpec {
  host?: string;
  to?: { kind?: string; name?: string };
  port?: { targetPort?: string | number };
  tls?: {
    termination?: string;
    insecureEdgeTerminationPolicy?: string;
    certificate?: string;
    externalCertificate?: { name?: string };
  };
}

export function useReachability(route: K8sResource) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const ns = route.metadata.namespace || '';
  const spec = route.spec as RouteSpec | undefined;
  const svcName = spec?.to?.kind === 'Service' || !spec?.to?.kind ? spec?.to?.name : undefined;
  return useQuery({
    queryKey: ['detail', 'route-reachability', clusterId, ns, route.metadata.name, route.metadata.resourceVersion],
    queryFn: async () => {
      const service = await read(async () => {
        if (!svcName) return null;
        try {
          return await k8sGet<ServiceLike & K8sResource>(`/api/v1/namespaces/${ns}/services/${encodeURIComponent(svcName)}`, clusterId);
        } catch (err) {
          if (err instanceof PulseError && err.statusCode === 404) return null;
          throw err;
        }
      });
      const selector = service.ok && service.value ? (service.value.spec?.selector ?? {}) : {};
      const selText = Object.entries(selector).map(([k, v]) => `${k}=${v}`).join(',');
      const [slices, pods, ingressControllers, routerPodsRaw] = await Promise.all([
        read(() => k8sList<EndpointSliceLike & K8sResource>(
          `/apis/discovery.k8s.io/v1/namespaces/${ns}/endpointslices?labelSelector=${encodeURIComponent(`kubernetes.io/service-name=${svcName ?? ''}`)}`, undefined, clusterId)),
        selText
          ? read(() => k8sList<PodLike & K8sResource>(`/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(selText)}`, undefined, clusterId))
          : Promise.resolve<Read<PodLike[]>>({ ok: true, value: [] }),
        read(() => k8sList<IngressControllerLike & K8sResource>('/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers', undefined, clusterId)),
        read(() => k8sList<K8sResource>(`/api/v1/namespaces/openshift-ingress/pods?labelSelector=${encodeURIComponent(ROUTER_LABEL)}`, undefined, clusterId)),
      ]);
      const routerPods: Read<Record<string, { ready: number; total: number }>> = routerPodsRaw.ok
        ? {
          ok: true,
          value: routerPodsRaw.value.reduce<Record<string, { ready: number; total: number }>>((acc, p) => {
            const ic = p.metadata.labels?.[ROUTER_LABEL];
            if (!ic) return acc;
            const ready = ((p.status as { conditions?: Array<{ type: string; status: string }> } | undefined)?.conditions ?? [])
              .some((c) => c.type === 'Ready' && c.status === 'True');
            acc[ic] = { ready: (acc[ic]?.ready ?? 0) + (ready ? 1 : 0), total: (acc[ic]?.total ?? 0) + 1 };
            return acc;
          }, {}),
        }
        : routerPodsRaw;
      const result = computeReachability({
        route: route as unknown as RouteLike, service, slices, pods, ingressControllers, routerPods,
      });
      return { result, service: service.ok ? service.value : null, checkedAt: Date.now() };
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

const ICON: Record<Hop['status'], React.ReactNode> = {
  pass: <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden />,
  fail: <XCircle className="h-4 w-4 text-red-400" aria-hidden />,
  unknown: <HelpCircle className="h-4 w-4 text-slate-400" aria-hidden />,
};
const WORD: Record<Hop['status'], string> = { pass: 'Pass', fail: 'Fail', unknown: 'Could not check' };
const WORD_CLASS: Record<Hop['status'], string> = { pass: 'text-emerald-400', fail: 'text-red-400', unknown: 'text-slate-400' };

export function RouteSections({ route, go }: { route: K8sResource; go: Go }) {
  const ns = route.metadata.namespace || '';
  return (
    <>
      <ReachabilitySection route={route} go={go} />
      <RouteTrafficSection route={route} />
      <RouteTlsSection route={route} />
      {ns && <ChangesCard namespace={ns} kind="Route" name={route.metadata.name} />}
    </>
  );
}

function ReachabilitySection({ route, go }: { route: K8sResource; go: Go }) {
  const q = useReachability(route);
  const ns = route.metadata.namespace || '';
  const fix = q.data?.result.fix ?? null;
  const svc = q.data?.service as (ServiceLike & K8sResource) | null | undefined;
  const { allowed: canPatch } = useCanI('patch', '', 'services', ns);
  const { open, dialog } = useActionDialog();

  const breaks = q.data?.result.breaksAt;
  const title = breaks ? `Reachability — breaks at ${breaks.label.toLowerCase()}` : 'Reachability';

  const applyFix = () => {
    if (!fix || !svc) return;
    const path = `/api/v1/namespaces/${ns}/services/${encodeURIComponent(fix.service)}`;
    const patch = targetPortPatch(svc.metadata.resourceVersion, fix);
    open({
      title: `Change targetPort on Service ${fix.service}?`,
      description: `Port ${fix.portLabel} will send to ${String(fix.to)} instead of ${String(fix.from)}. No restart: it takes effect as soon as the endpoints update. Undo: set targetPort back to ${String(fix.from)}.`,
      confirmLabel: 'Change targetPort',
      what: 'The Service change',
      body: (
        <pre className="mt-2 rounded border border-slate-800 bg-slate-950 p-2 font-mono text-xs">
          <span className="text-red-300">- targetPort: {String(fix.from)}</span>{'\n'}
          <span className="text-emerald-300">+ targetPort: {String(fix.to)}</span>
        </pre>
      ),
      run: async (cid) => {
        // Dry run first; a refusal here changes nothing.
        await k8sPatch(`${path}?dryRun=All`, patch, JSON_PATCH, cid);
        return k8sPatch(path, patch, JSON_PATCH, cid);
      },
      success: `Service ${fix.service} now sends to ${String(fix.to)}`,
      successDetail: 'Recheck in a few seconds to see the endpoints update.',
      onDone: () => { void q.refetch(); },
    });
  };

  return (
    <DetailSection
      title={title}
      actions={(
        <Button size="sm" variant="secondary" onClick={() => q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? 'animate-spin' : ''}`} /> Recheck
        </Button>
      )}
    >
      {q.isError ? (
        <LoadError title="Reachability could not be checked" error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading || !q.data ? (
        <p className="flex items-center gap-2 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" /> Checking each hop…</p>
      ) : (
        <div className="flex flex-col gap-3">
          {breaks ? (
            <p className="text-sm text-red-300">Breaks at {breaks.label.toLowerCase()}: {breaks.detail}</p>
          ) : (
            <p className="text-sm text-slate-300">No hop Pulse can check is failing.{q.data.result.hops.some((h) => h.status === 'unknown' && h.id !== 'dns') ? ' Some hops could not be checked.' : ''}</p>
          )}
          <ol className="flex flex-col gap-2" aria-label="Reachability hops">
            {q.data.result.hops.map((h, i) => (
              <li key={h.id} className="flex items-start gap-2 text-xs">
                <span className="mt-0.5 w-4 text-right text-faint">{i + 1}</span>
                {ICON[h.status]}
                <div className="min-w-0">
                  <span className="font-medium text-slate-200">{h.label}</span>{' '}
                  <span className={WORD_CLASS[h.status]}>{WORD[h.status]}</span>
                  <p className="text-slate-400">{h.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          {fix && (
            <div className="rounded-lg border border-slate-700 bg-slate-950/60 p-3 text-xs">
              <p className="font-medium text-slate-100">Point Service {fix.service} at port {String(fix.to)}</p>
              <p className="mt-1 text-slate-400">{fix.reason} No restart; takes effect in seconds. Undo: set it back to {String(fix.from)}.</p>
              <pre className="mt-2 font-mono">
                <span className="text-red-300">- targetPort: {String(fix.from)}</span>{'\n'}
                <span className="text-emerald-300">+ targetPort: {String(fix.to)}</span>
              </pre>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={applyFix} disabled={!canPatch} title={canPatch ? undefined : 'You do not have permission to change Services in this namespace'}>
                  Review and apply
                </Button>
                <Button size="sm" variant="secondary" onClick={() => go(`/r/v1~services/${ns}/${fix.service}`, fix.service)}>Open Service</Button>
              </div>
            </div>
          )}
          <p className="text-[11px] text-faint">Checked {formatClock(q.data.checkedAt)}. Every check is a read with your own permissions; nothing is sent to the pods.</p>
        </div>
      )}
      {dialog}
    </DetailSection>
  );
}

function RouteTrafficSection({ route }: { route: K8sResource }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const remote = !metricsAvailableFor(clusterId);
  const ns = sanitizePromQL(route.metadata.namespace || '');
  const name = sanitizePromQL(route.metadata.name);
  const sel = `exported_namespace="${ns}",route="${name}"`;
  const end = Math.floor(Date.now() / 60_000) * 60;
  const start = end - 3 * 3600;
  const q = useQuery({
    queryKey: ['detail', 'route-traffic', clusterId, ns, name, end],
    enabled: !remote,
    queryFn: async () => {
      const [all, errs, rps, rate5xx] = await Promise.all([
        queryRange(`sum(rate(haproxy_backend_http_responses_total{${sel}}[5m]))`, start, end, undefined, clusterId),
        queryRange(`sum(rate(haproxy_backend_http_responses_total{${sel},code="5xx"}[5m]))`, start, end, undefined, clusterId),
        queryInstant(`sum(rate(haproxy_backend_http_responses_total{${sel}}[5m]))`, undefined, clusterId),
        queryInstant(`sum(rate(haproxy_backend_http_responses_total{${sel},code="5xx"}[5m])) / sum(rate(haproxy_backend_http_responses_total{${sel}}[5m]))`, undefined, clusterId),
      ]);
      return { all, errs, rps: rps[0]?.value ?? null, rate5xx: rate5xx[0]?.value ?? null };
    },
    retry: false,
    staleTime: 60_000,
  });
  const series = q.data ? [
    ...q.data.all.map((s) => ({ id: 'rps', label: 'requests/s', data: seriesToDataPoints(s), color: CHART_COLORS.blue })),
    ...q.data.errs.map((s) => ({ id: '5xx', label: '5xx/s', data: seriesToDataPoints(s), color: CHART_COLORS.red })),
  ] : [];
  const pct = q.data?.rate5xx;
  return (
    <DetailSection title="Traffic, last 3h">
      {remote ? <RemoteMetricsNotice what="Router metrics" compact /> : q.isError ? (
        <LoadError title="Router metrics could not be loaded" error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <p className="flex items-center gap-2 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</p>
      ) : series.length === 0 ? (
        <p className="text-xs text-slate-400">The router has no request samples for this route in the last 3h.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-slate-300">
            {q.data?.rps != null ? `${q.data.rps.toFixed(1)} requests/s` : 'requests/s unknown'}
            {' · '}
            {pct != null && Number.isFinite(pct) ? <span className={pct > 0.05 ? 'text-red-300' : undefined}>{(pct * 100).toFixed(1)}% 5xx (5m)</span> : '5xx rate unknown'}
          </p>
          <MetricsChart series={series} height={140} timeRange={[start, end]} yAxisFormat={(v) => v.toFixed(1)} showLegend />
          <p className="text-[11px] text-faint">From the router's HAProxy metrics.</p>
        </div>
      )}
    </DetailSection>
  );
}

function RouteTlsSection({ route }: { route: K8sResource }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const ns = route.metadata.namespace || '';
  const tls = (route.spec as RouteSpec | undefined)?.tls;
  const ext = tls?.externalCertificate?.name;
  const extQ = useQuery({
    queryKey: ['detail', 'route-ext-cert', clusterId, ns, ext],
    enabled: !!ext,
    queryFn: () => k8sGet<{ data?: Record<string, string> }>(`/api/v1/namespaces/${ns}/secrets/${encodeURIComponent(ext!)}`, clusterId),
    retry: false,
  });
  if (!tls) {
    return (
      <DetailSection title="TLS">
        <p className="text-xs text-amber-300">No TLS: this route serves plain HTTP.</p>
      </DetailSection>
    );
  }
  let expires: Date | null = null;
  let source = 'the router\'s default certificate';
  let note: string | null = null;
  if (tls.certificate) {
    source = 'inline on the route';
    try { expires = certNotAfterFromSecretData(btoa(tls.certificate)); } catch { expires = null; }
    if (!expires) note = 'The inline certificate could not be read.';
  } else if (ext) {
    source = `Secret ${ext}`;
    if (extQ.isError) note = `Could not read Secret ${ext}: ${reason(extQ.error)}.`;
    else if (extQ.data) {
      expires = certNotAfterFromSecretData(extQ.data.data?.['tls.crt']);
      if (!expires) note = `Secret ${ext} has no readable tls.crt.`;
    }
  }
  const days = expires ? Math.floor((expires.getTime() - Date.now()) / 86_400_000) : null;
  return (
    <DetailSection title="TLS">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-faint">Termination</dt>
        <dd className="text-slate-200">{tls.termination ?? '—'}{tls.insecureEdgeTerminationPolicy ? ` · insecure ${tls.insecureEdgeTerminationPolicy.toLowerCase()}` : ''}</dd>
        <dt className="text-faint">Certificate</dt>
        <dd className="text-slate-200">{source}</dd>
        {expires && (<>
          <dt className="text-faint">Expires</dt>
          <dd className={days !== null && days < 14 ? 'text-amber-300' : 'text-slate-200'}>
            {expires.toLocaleDateString()} · {days! < 0 ? `expired ${-days!} days ago` : `in ${days} days`}
          </dd>
        </>)}
      </dl>
      {note && <p className="mt-1 text-xs text-slate-400">{note}</p>}
    </DetailSection>
  );
}
