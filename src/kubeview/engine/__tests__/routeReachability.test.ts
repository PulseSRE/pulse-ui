import { describe, expect, it } from 'vitest';
import { computeReachability, servicePortForRoute, targetPortPatch, type ReachabilityInput } from '../routeReachability';

const ok = <T,>(value: T) => ({ ok: true as const, value });
const no = (reason: string) => ({ ok: false as const, reason });

function base(): ReachabilityInput {
  return {
    route: {
      metadata: { name: 'storefront', namespace: 'shop' },
      spec: { host: 'storefront.apps.example', to: { kind: 'Service', name: 'storefront' }, port: { targetPort: 'http' } },
      status: { ingress: [{ routerName: 'default', conditions: [{ type: 'Admitted', status: 'True' }] }] },
    },
    service: ok({ metadata: { name: 'storefront' }, spec: { selector: { app: 'storefront' }, ports: [{ name: 'http', port: 80, targetPort: 8080 }] } }),
    slices: ok([{ ports: [{ name: 'http', port: 8080 }], endpoints: [{ conditions: { ready: true } }, { conditions: { ready: true } }, {}] }]),
    pods: ok([1, 2, 3].map((i) => ({ metadata: { name: `p${i}` }, spec: { containers: [{ name: 'web', ports: [{ name: 'http', containerPort: 8080 }] }] } }))),
    ingressControllers: ok([{ metadata: { name: 'default' }, status: { conditions: [{ type: 'Available', status: 'True' }] } }]),
    routerPods: ok({ default: { ready: 2, total: 2 } }),
  };
}

const status = (r: ReturnType<typeof computeReachability>) => Object.fromEntries(r.hops.map((h) => [h.id, h.status]));

describe('computeReachability', () => {
  it('passes every hop it can check; DNS is never claimed', () => {
    const r = computeReachability(base());
    expect(status(r)).toEqual({ dns: 'unknown', router: 'pass', admitted: 'pass', service: 'pass', endpoints: 'pass', pods: 'pass' });
    expect(r.breaksAt).toBeNull();
    expect(r.fix).toBeNull();
    // An endpoint with no ready condition counts as ready (EndpointSlice semantics).
    expect(r.hops.find((h) => h.id === 'endpoints')!.detail).toContain('3 of 3');
  });

  it('finds the port mismatch at the pods and proposes the named port', () => {
    const input = base();
    input.pods = ok([{ metadata: { name: 'p1' }, spec: { containers: [{ name: 'web', ports: [{ name: 'https', containerPort: 8443 }] }] } }]);
    const r = computeReachability(input);
    expect(r.breaksAt?.id).toBe('pods');
    expect(r.breaksAt?.detail).toContain('8443 (https)');
    expect(r.fix).toMatchObject({ service: 'storefront', portIndex: 0, from: 8080, to: 'https' });
  });

  it('proposes no fix when the pods disagree on the port', () => {
    const input = base();
    input.pods = ok([
      { metadata: { name: 'a' }, spec: { containers: [{ name: 'c', ports: [{ containerPort: 9000 }] }] } },
      { metadata: { name: 'b' }, spec: { containers: [{ name: 'c', ports: [{ containerPort: 9001 }] }] } },
    ]);
    const r = computeReachability(input);
    expect(r.breaksAt?.id).toBe('pods');
    expect(r.fix).toBeNull();
  });

  it('reports pods that declare no ports as unknown, not failing', () => {
    const input = base();
    input.pods = ok([{ metadata: { name: 'p' }, spec: { containers: [{ name: 'c' }] } }]);
    expect(computeReachability(input).hops.find((h) => h.id === 'pods')!.status).toBe('unknown');
  });

  it('a read failure is unknown with the reason, never pass', () => {
    const input = base();
    input.routerPods = no('403 on pods in openshift-ingress');
    input.slices = no('403 on endpointslices');
    const r = computeReachability(input);
    expect(status(r).router).toBe('unknown');
    expect(r.hops.find((h) => h.id === 'router')!.detail).toContain('403');
    expect(status(r).endpoints).toBe('unknown');
    expect(r.breaksAt).toBeNull();
  });

  it('a route not admitted breaks at Admitted with the router reason', () => {
    const input = base();
    input.route.status = { ingress: [{ routerName: 'default', conditions: [{ type: 'Admitted', status: 'False', reason: 'HostAlreadyClaimed', message: 'route web already exposes storefront.apps.example' }] }] };
    const r = computeReachability(input);
    expect(r.breaksAt?.id).toBe('admitted');
    expect(r.breaksAt?.detail).toContain('HostAlreadyClaimed');
  });

  it('a missing Service and an unknown route port fail at Service', () => {
    const missing = base();
    missing.service = ok(null);
    expect(computeReachability(missing).breaksAt?.detail).toContain('does not exist');
    const wrongPort = base();
    wrongPort.route.spec!.port = { targetPort: 'metrics' };
    const r = computeReachability(wrongPort);
    expect(r.breaksAt?.id).toBe('service');
    expect(r.breaksAt?.detail).toContain('no port by that name');
  });

  it('no endpoints: says the selector matches no pods', () => {
    const input = base();
    input.slices = ok([]);
    input.pods = ok([]);
    const r = computeReachability(input);
    expect(r.breaksAt?.id).toBe('endpoints');
    expect(r.breaksAt?.detail).toContain('app=storefront matches no pods');
  });

  it('endpoints present but none ready', () => {
    const input = base();
    input.slices = ok([{ endpoints: [{ conditions: { ready: false } }] }]);
    expect(computeReachability(input).breaksAt?.detail).toContain('0 of 1');
  });

  it('a router that is not Available fails the router hop', () => {
    const input = base();
    input.ingressControllers = ok([{ metadata: { name: 'default' }, status: { conditions: [{ type: 'Available', status: 'False', message: 'no replicas' }] } }]);
    expect(computeReachability(input).breaksAt?.id).toBe('router');
  });
});

describe('servicePortForRoute', () => {
  it('matches by name, targetPort or port, and falls back to the only port', () => {
    const svc = { metadata: { name: 's' }, spec: { ports: [{ name: 'http', port: 80, targetPort: 8080 }, { name: 'admin', port: 9090, targetPort: 9090 }] } };
    const r = (tp?: string | number) => servicePortForRoute({ metadata: { name: 'r' }, spec: { port: tp === undefined ? undefined : { targetPort: tp } } }, svc)?.index;
    expect(r('http')).toBe(0);
    expect(r(9090)).toBe(1);
    expect(r('8080')).toBe(0);
    expect(r(undefined)).toBe(0);
    expect(r('nope')).toBeUndefined();
  });
});

describe('targetPortPatch', () => {
  it('guards on resourceVersion and the old value', () => {
    expect(targetPortPatch('42', { service: 's', portIndex: 1, portLabel: 'http', from: 8080, to: 'https', reason: '' })).toEqual([
      { op: 'test', path: '/metadata/resourceVersion', value: '42' },
      { op: 'test', path: '/spec/ports/1/targetPort', value: 8080 },
      { op: 'replace', path: '/spec/ports/1/targetPort', value: 'https' },
    ]);
  });
});
