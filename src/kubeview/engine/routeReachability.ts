/**
 * Where a request to an OpenShift Route stops: DNS → router → admitted →
 * Service → endpoints → pods, each hop read from the API and marked
 * pass, fail or unknown.
 *
 * Read-only and pure: the caller fetches the objects, this decides. A hop
 * whose input could not be read is `unknown` with the reason, never `pass`:
 * a 403 on router pods must not read as "router healthy". DNS is always
 * `unknown`: public DNS is outside the cluster and the browser cannot resolve
 * through it.
 *
 * Pods "listen" only as far as their containers declare `ports`. A declared
 * port that does not match the Service's targetPort is strong evidence, not
 * proof, so the text says "declare".
 */

export type HopId = 'dns' | 'router' | 'admitted' | 'service' | 'endpoints' | 'pods';
export type HopStatus = 'pass' | 'fail' | 'unknown';

export interface Hop {
  id: HopId;
  label: string;
  status: HopStatus;
  detail: string;
}

/** A change to the Service that would point it at the port the pods declare. */
export interface TargetPortFix {
  service: string;
  portIndex: number;
  portLabel: string;
  from: string | number;
  to: string | number;
  reason: string;
}

export interface Reachability {
  hops: Hop[];
  /** The first failing hop, if any. */
  breaksAt: Hop | null;
  fix: TargetPortFix | null;
}

interface Condition { type?: string; status?: string; reason?: string; message?: string; lastTransitionTime?: string }

export interface RouteLike {
  metadata: { name: string; namespace?: string };
  spec?: {
    host?: string;
    to?: { kind?: string; name?: string };
    port?: { targetPort?: string | number };
  };
  status?: { ingress?: Array<{ routerName?: string; host?: string; conditions?: Condition[] }> };
}

export interface ServicePort { name?: string; port: number; targetPort?: string | number; protocol?: string }
export interface ServiceLike {
  metadata: { name: string };
  spec?: { selector?: Record<string, string>; ports?: ServicePort[]; type?: string };
}

export interface EndpointSliceLike {
  ports?: Array<{ name?: string; port?: number }> | null;
  endpoints?: Array<{ conditions?: { ready?: boolean }; targetRef?: { kind?: string; name?: string } }>;
}

export interface PodLike {
  metadata: { name: string };
  spec?: { containers?: Array<{ name: string; ports?: Array<{ name?: string; containerPort: number; protocol?: string }> }> };
}

export interface IngressControllerLike {
  metadata: { name: string };
  status?: { conditions?: Condition[] };
}

/** Either the value, or why it could not be read. */
export type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface ReachabilityInput {
  route: RouteLike;
  /** null when the Service named by the route does not exist (404). */
  service: Read<ServiceLike | null>;
  slices: Read<EndpointSliceLike[]>;
  /** Pods selected by the Service. */
  pods: Read<PodLike[]>;
  ingressControllers: Read<IngressControllerLike[]>;
  /** Ready / total router pods for each IngressController name. */
  routerPods: Read<Record<string, { ready: number; total: number }>>;
}

const cond = (conds: Condition[] | undefined, type: string) => conds?.find((c) => c.type === type);

function routerHop(input: ReachabilityInput): Hop {
  const label = 'Router';
  const names = (input.route.status?.ingress ?? []).map((i) => i.routerName).filter((n): n is string => !!n);
  if (names.length === 0) {
    return { id: 'router', label, status: 'fail', detail: 'No router has picked up this route (status.ingress is empty).' };
  }
  if (!input.ingressControllers.ok) return { id: 'router', label, status: 'unknown', detail: `Could not check: ${input.ingressControllers.reason}` };
  if (!input.routerPods.ok) return { id: 'router', label, status: 'unknown', detail: `Could not check router pods: ${input.routerPods.reason}` };
  const parts: string[] = [];
  let anyHealthy = false;
  for (const name of names) {
    const ic = input.ingressControllers.value.find((c) => c.metadata.name === name);
    const pods = input.routerPods.value[name];
    if (!ic) { parts.push(`IngressController ${name} not found`); continue; }
    const available = cond(ic.status?.conditions, 'Available');
    const podText = pods ? `${pods.ready}/${pods.total} router pods ready` : 'router pods not found';
    const ok = available?.status === 'True' && !!pods && pods.ready > 0;
    if (ok) anyHealthy = true;
    parts.push(`IngressController ${name} · ${available?.status === 'True' ? 'Available' : `not Available${available?.message ? ` (${available.message})` : ''}`} · ${podText}`);
  }
  return { id: 'router', label, status: anyHealthy ? 'pass' : 'fail', detail: parts.join('; ') };
}

function admittedHop(route: RouteLike): Hop {
  const label = 'Admitted';
  const ingress = route.status?.ingress ?? [];
  if (ingress.length === 0) return { id: 'admitted', label, status: 'fail', detail: 'No router has admitted this route.' };
  const admitted = ingress.filter((i) => cond(i.conditions, 'Admitted')?.status === 'True');
  if (admitted.length > 0) {
    const i = admitted[0];
    const at = cond(i.conditions, 'Admitted')?.lastTransitionTime;
    return { id: 'admitted', label, status: 'pass', detail: `Admitted by router ${i.routerName ?? 'default'}${at ? ` since ${new Date(at).toLocaleString()}` : ''}.` };
  }
  const rejected = ingress.map((i) => cond(i.conditions, 'Admitted')).find((c) => c?.status === 'False');
  return {
    id: 'admitted', label, status: 'fail',
    detail: rejected ? `Not admitted: ${rejected.reason ?? 'rejected'}${rejected.message ? ` — ${rejected.message}` : ''}` : 'The router has not admitted this route yet.',
  };
}

/** The Service port the route sends to, by the route's targetPort, or the only port. */
export function servicePortForRoute(route: RouteLike, svc: ServiceLike): { port: ServicePort; index: number } | null {
  const ports = svc.spec?.ports ?? [];
  const want = route.spec?.port?.targetPort;
  if (want === undefined || want === '') {
    return ports.length >= 1 ? { port: ports[0], index: 0 } : null;
  }
  const idx = ports.findIndex((p) =>
    (typeof want === 'string' && (p.name === want || String(p.targetPort) === want || String(p.port) === want))
    || (typeof want === 'number' && (p.targetPort === want || p.port === want)),
  );
  return idx >= 0 ? { port: ports[idx], index: idx } : null;
}

function selectorText(sel: Record<string, string> | undefined): string {
  return sel && Object.keys(sel).length ? Object.entries(sel).map(([k, v]) => `${k}=${v}`).join(',') : 'none';
}

export function computeReachability(input: ReachabilityInput): Reachability {
  const { route } = input;
  const host = route.spec?.host ?? route.status?.ingress?.[0]?.host;
  const hops: Hop[] = [];
  let fix: TargetPortFix | null = null;

  hops.push({
    id: 'dns', label: 'DNS', status: 'unknown',
    detail: host
      ? `${host} must resolve to the router's load balancer. Public DNS is outside the cluster, so Pulse cannot test it from here.`
      : 'The route has no host yet.',
  });
  hops.push(routerHop(input));
  hops.push(admittedHop(route));

  // Service
  const to = route.spec?.to;
  let svcPort: { port: ServicePort; index: number } | null = null;
  let svc: ServiceLike | null = null;
  if (to?.kind && to.kind !== 'Service') {
    hops.push({ id: 'service', label: 'Service', status: 'unknown', detail: `The route sends to a ${to.kind}, which Pulse does not trace.` });
  } else if (!input.service.ok) {
    hops.push({ id: 'service', label: 'Service', status: 'unknown', detail: `Could not check: ${input.service.reason}` });
  } else if (input.service.value === null) {
    hops.push({ id: 'service', label: 'Service', status: 'fail', detail: `Service ${to?.name ?? '?'} does not exist.` });
  } else {
    svc = input.service.value;
    svcPort = servicePortForRoute(route, svc);
    const sel = selectorText(svc.spec?.selector);
    if (!svcPort) {
      const want = route.spec?.port?.targetPort;
      hops.push({
        id: 'service', label: 'Service', status: 'fail',
        detail: `The route asks for port ${String(want)}, but Service ${svc.metadata.name} has no port by that name or number (it has ${(svc.spec?.ports ?? []).map((p) => p.name ?? p.port).join(', ') || 'no ports'}).`,
      });
    } else {
      const tp = svcPort.port.targetPort ?? svcPort.port.port;
      hops.push({
        id: 'service', label: 'Service', status: 'pass',
        detail: `${svc.metadata.name} · port ${svcPort.port.port}${svcPort.port.name ? ` (${svcPort.port.name})` : ''} → targetPort ${tp} · selector ${sel}`,
      });
    }
  }

  // Endpoints
  const targetPort = svcPort ? (svcPort.port.targetPort ?? svcPort.port.port) : undefined;
  if (!svc || !svcPort) {
    hops.push({ id: 'endpoints', label: 'Endpoints', status: 'unknown', detail: 'Not checked: the Service hop did not pass.' });
  } else if (!input.slices.ok) {
    hops.push({ id: 'endpoints', label: 'Endpoints', status: 'unknown', detail: `Could not check: ${input.slices.reason}` });
  } else {
    const eps = input.slices.value.flatMap((s) => s.endpoints ?? []);
    const ready = eps.filter((e) => e.conditions?.ready !== false).length;
    const noSelector = !svc.spec?.selector || Object.keys(svc.spec.selector).length === 0;
    if (eps.length === 0) {
      const podsKnown = input.pods.ok ? input.pods.value.length : null;
      hops.push({
        id: 'endpoints', label: 'Endpoints', status: 'fail',
        detail: noSelector
          ? 'No endpoints. The Service has no selector, so its endpoints must be managed by hand or another controller.'
          : podsKnown === 0
            ? `No endpoints: selector ${selectorText(svc.spec?.selector)} matches no pods.`
            : 'No endpoints: no ready pod matches the selector.',
      });
    } else if (ready === 0) {
      hops.push({ id: 'endpoints', label: 'Endpoints', status: 'fail', detail: `0 of ${eps.length} addresses ready: the pods are failing their readiness checks.` });
    } else {
      hops.push({ id: 'endpoints', label: 'Endpoints', status: 'pass', detail: `${ready} of ${eps.length} addresses ready${targetPort !== undefined ? ` on port ${targetPort}` : ''}.` });
    }
  }

  // Pods
  if (!svc || !svcPort || targetPort === undefined) {
    hops.push({ id: 'pods', label: 'Pods', status: 'unknown', detail: 'Not checked: the Service hop did not pass.' });
  } else if (!input.pods.ok) {
    hops.push({ id: 'pods', label: 'Pods', status: 'unknown', detail: `Could not check: ${input.pods.reason}` });
  } else if (input.pods.value.length === 0) {
    hops.push({ id: 'pods', label: 'Pods', status: 'fail', detail: `No pods match selector ${selectorText(svc.spec?.selector)}.` });
  } else {
    const declared = input.pods.value.flatMap((p) => (p.spec?.containers ?? []).flatMap((c) => c.ports ?? []));
    if (declared.length === 0) {
      hops.push({ id: 'pods', label: 'Pods', status: 'unknown', detail: 'The containers declare no ports, so Pulse cannot see what they listen on.' });
    } else {
      const matches = typeof targetPort === 'number'
        ? declared.some((p) => p.containerPort === targetPort)
        : declared.some((p) => p.name === targetPort);
      if (matches) {
        hops.push({ id: 'pods', label: 'Pods', status: 'pass', detail: `${input.pods.value.length} pod${input.pods.value.length === 1 ? '' : 's'} declare port ${targetPort}.` });
      } else {
        const distinct = [...new Map(declared.map((p) => [`${p.containerPort}/${p.name ?? ''}`, p])).values()];
        const listed = distinct.map((p) => `${p.containerPort}${p.name ? ` (${p.name})` : ''}`).join(', ');
        hops.push({
          id: 'pods', label: 'Pods', status: 'fail',
          detail: `The Service sends to ${typeof targetPort === 'number' ? 'port' : 'named port'} ${targetPort}, but the containers declare ${listed}.`,
        });
        // Suggest a fix only when the pods agree on one port.
        if (distinct.length === 1) {
          const only = distinct[0];
          fix = {
            service: svc.metadata.name,
            portIndex: svcPort.index,
            portLabel: svcPort.port.name ?? String(svcPort.port.port),
            from: targetPort,
            to: only.name ?? only.containerPort,
            reason: only.name
              ? `Uses the port name, so a future port number change in the pods does not break it again.`
              : `Every selected pod declares ${only.containerPort}.`,
          };
        }
      }
    }
  }

  const breaksAt = hops.find((h) => h.status === 'fail') ?? null;
  return { hops, breaksAt, fix };
}

/** JSON Patch that changes one Service port's targetPort, guarded by resourceVersion. */
export function targetPortPatch(resourceVersion: string | undefined, fix: TargetPortFix): Array<Record<string, unknown>> {
  const ops: Array<Record<string, unknown>> = [];
  if (resourceVersion) ops.push({ op: 'test', path: '/metadata/resourceVersion', value: resourceVersion });
  ops.push({ op: 'test', path: `/spec/ports/${fix.portIndex}/targetPort`, value: fix.from });
  ops.push({ op: 'replace', path: `/spec/ports/${fix.portIndex}/targetPort`, value: fix.to });
  return ops;
}
