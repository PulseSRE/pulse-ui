/** Stuck deletions: what counts as stuck, and the plain-words reason for each. */
import { describe, it, expect } from 'vitest';
import { STUCK_KINDS, explainStuck, stuckObjects } from '../stuckDeletion';
import type { K8sResource } from '../renderers';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const kind = (k: string) => STUCK_KINDS.find((x) => x.kind === k)!;
const obj = (o: Record<string, unknown>) => o as unknown as K8sResource;

const nodes = [
  obj({ metadata: { name: 'worker-1' }, status: { conditions: [{ type: 'Ready', status: 'True' }] } }),
  obj({ metadata: { name: 'worker-9' }, status: { conditions: [{ type: 'Ready', status: 'Unknown' }] } }),
];
const pods = [obj({ metadata: { name: 'pg-0', namespace: 'db' }, spec: { volumes: [{ persistentVolumeClaim: { claimName: 'data-pg-0' } }] } })];
const ctx = { pods, nodes };

describe('stuckObjects', () => {
  it('lists only deletions older than five minutes, oldest first, with namespace only for namespaced kinds', () => {
    const rows = stuckObjects([
      { kind: kind('Pod'), items: [obj({ metadata: { name: 'fresh', namespace: 'a', deletionTimestamp: ago(2) } }), obj({ metadata: { name: 'old', namespace: 'a', deletionTimestamp: ago(30) } }), obj({ metadata: { name: 'alive', namespace: 'a' } })] },
      { kind: kind('Namespace'), items: [obj({ metadata: { name: 'team-x', namespace: 'ignored', deletionTimestamp: ago(90) }, spec: { finalizers: ['kubernetes'] } })] },
    ], ctx, NOW);
    expect(rows.map((r) => [r.kind, r.namespace, r.name])).toEqual([['Namespace', undefined, 'team-x'], ['Pod', 'a', 'old']]);
    expect(rows[0].finalizers).toEqual(['kubernetes']);
  });
  it('never lists Secrets', () => {
    expect(STUCK_KINDS.some((k) => k.kind === 'Secret')).toBe(false);
  });
});

describe('explainStuck', () => {
  it('PVC protection names the pod still mounting it', () => {
    const pvc = obj({ metadata: { name: 'data-pg-0', namespace: 'db', finalizers: ['kubernetes.io/pvc-protection'], deletionTimestamp: ago(10) } });
    expect(explainStuck('PersistentVolumeClaim', pvc, ctx, NOW)).toBe('Still mounted by pod pg-0; it is released when that pod is gone.');
  });
  it('PV protection names the claim it is bound to', () => {
    const pv = obj({ metadata: { name: 'pv1', finalizers: ['kubernetes.io/pv-protection'] }, spec: { claimRef: { namespace: 'db', name: 'data-pg-0' } }, status: { phase: 'Bound' } });
    expect(explainStuck('PersistentVolume', pv, ctx, NOW)).toBe('Still bound to claim db/data-pg-0.');
  });
  it('an operator finalizer names its domain and says nothing removes it if the controller is gone', () => {
    const o = obj({ metadata: { name: 'x', finalizers: ['postgres-operator.crunchydata.com/finalizer'] } });
    expect(explainStuck('Deployment', o, ctx, NOW)).toMatch(/\(postgres-operator\.crunchydata\.com\) must finish.*If that controller is gone, nothing will\./);
  });
  it('foreground deletion waits for dependents', () => {
    expect(explainStuck('Deployment', obj({ metadata: { name: 'x', finalizers: ['foregroundDeletion'] } }), ctx, NOW)).toMatch(/objects it owns/);
  });
  it('a namespace reports its deletion conditions', () => {
    const ns = obj({ metadata: { name: 'team-x' }, status: { conditions: [
      { type: 'NamespaceContentRemaining', status: 'True', message: 'Some resources are remaining: widgets.acme.io has 2 resource instances' },
      { type: 'NamespaceDeletionDiscoveryFailure', status: 'False' },
    ] } });
    expect(explainStuck('Namespace', ns, ctx, NOW)).toBe('NamespaceContentRemaining: Some resources are remaining: widgets.acme.io has 2 resource instances');
  });
  it('a pod on a node that is not reporting says so', () => {
    const p = obj({ metadata: { name: 'web', deletionTimestamp: ago(20) }, spec: { nodeName: 'worker-9' } });
    expect(explainStuck('Pod', p, ctx, NOW)).toBe('Its node worker-9 is not reporting, so the kubelet cannot confirm the pod stopped.');
  });
  it('a pod past its grace period on a healthy node', () => {
    const p = obj({ metadata: { name: 'web', deletionTimestamp: ago(20), deletionGracePeriodSeconds: 60 }, spec: { nodeName: 'worker-1' } });
    expect(explainStuck('Pod', p, ctx, NOW)).toBe('Past its 60s grace period; the kubelet on worker-1 has not confirmed it stopped.');
  });
  it('nothing left holding it', () => {
    expect(explainStuck('ConfigMap', obj({ metadata: { name: 'c' } }), ctx, NOW)).toMatch(/No finalizer is left/);
  });
});
