/** Right-sizing: owner mapping, proposals, verdicts, and the patch that applies them. */
import { describe, it, expect } from 'vitest';
import {
  cpuRequestFor, memRequestFor, podOwners, rightSize, rightSizePatch, usageByWorkload, parseCpuMillis, parseMemBytes,
} from '../rightSize';
import type { K8sResource } from '../renderers';

const Mi = 1024 * 1024;
const Gi = 1024 * Mi;
const OLD = '2026-11-01T00:00:00Z';
const NOW = Date.parse('2026-12-09T00:00:00Z');

const dep = (name: string, containers: unknown[], extra: Record<string, unknown> = {}) => ({
  apiVersion: 'apps/v1', kind: 'Deployment',
  metadata: { name, namespace: 'shop', resourceVersion: '41', creationTimestamp: OLD, ...extra },
  spec: { replicas: 3, template: { spec: { containers } } },
}) as unknown as K8sResource;

const pod = (name: string, owner: { kind: string; name: string }) => ({
  metadata: { name, namespace: 'shop', ownerReferences: [{ ...owner, controller: true }] },
}) as unknown as K8sResource;
const rs = (name: string, deployment: string) => ({
  metadata: { name, namespace: 'shop', ownerReferences: [{ kind: 'Deployment', name: deployment, controller: true }] },
}) as unknown as K8sResource;

describe('owner mapping', () => {
  it('maps pods through ReplicaSets to Deployments, and directly to StatefulSets/DaemonSets', () => {
    const owners = podOwners(
      [pod('web-7d9-a', { kind: 'ReplicaSet', name: 'web-7d9' }), pod('db-0', { kind: 'StatefulSet', name: 'db' }), pod('orphan', { kind: 'ReplicaSet', name: 'gone' }), pod('job-x', { kind: 'Job', name: 'j' })],
      [rs('web-7d9', 'web')],
    );
    expect(owners.get('shop/web-7d9-a')).toEqual({ kind: 'Deployment', name: 'web', namespace: 'shop' });
    expect(owners.get('shop/db-0')).toEqual({ kind: 'StatefulSet', name: 'db', namespace: 'shop' });
    expect(owners.has('shop/orphan')).toBe(false);
    expect(owners.has('shop/job-x')).toBe(false);
  });
  it('takes the highest pod per workload container', () => {
    const owners = podOwners([pod('a', { kind: 'StatefulSet', name: 'db' }), pod('b', { kind: 'StatefulSet', name: 'db' })], []);
    const u = usageByWorkload([
      { namespace: 'shop', pod: 'a', container: 'pg', value: 0.2 },
      { namespace: 'shop', pod: 'b', container: 'pg', value: 0.5 },
      { namespace: 'shop', pod: 'unknown', container: 'pg', value: 9 },
    ], owners);
    expect(u.get('StatefulSet/shop/db/pg')).toBe(0.5);
    expect(u.size).toBe(1);
  });
});

describe('proposals', () => {
  it('requests are p95 + 15% in tidy steps, with floors', () => {
    expect(cpuRequestFor(0.2)).toBe(230);
    expect(cpuRequestFor(0.001)).toBe(10);
    expect(cpuRequestFor(2)).toBe(2300);
    expect(memRequestFor(200 * Mi)).toBe(240 * Mi);
    expect(memRequestFor(1 * Mi)).toBe(32 * Mi);
    expect(memRequestFor(2 * Gi)).toBe(Math.ceil((2 * Gi * 1.15) / (64 * Mi)) * 64 * Mi);
  });
  it('parses quantities', () => {
    expect(parseCpuMillis('250m')).toBe(250);
    expect(parseCpuMillis('2')).toBe(2000);
    expect(parseMemBytes('512Mi')).toBe(512 * Mi);
    expect(parseMemBytes('1G')).toBe(1e9);
    expect(parseMemBytes('junk')).toBeNull();
  });
});

describe('verdicts', () => {
  const cpu = new Map<string, number>();
  const mem = new Map<string, number>();
  const set = (name: string, container: string, c: number, m: number) => { cpu.set(`Deployment/shop/${name}/${container}`, c); mem.set(`Deployment/shop/${name}/${container}`, m); };
  set('fat', 'app', 0.05, 100 * Mi);
  set('tight', 'app', 0.6, 900 * Mi);
  set('bare', 'app', 0.1, 50 * Mi);
  set('fine', 'app', 0.2, 200 * Mi);
  set('new', 'app', 0.05, 50 * Mi);
  const rows = rightSize([
    dep('fat', [{ name: 'app', resources: { requests: { cpu: '2', memory: '4Gi' } } }]),
    dep('tight', [{ name: 'app', resources: { requests: { cpu: '500m', memory: '512Mi' }, limits: { memory: '1Gi' } } }]),
    dep('bare', [{ name: 'app' }]),
    dep('fine', [{ name: 'app', resources: { requests: { cpu: '300m', memory: '256Mi' } } }]),
    dep('new', [{ name: 'app', resources: { requests: { cpu: '2', memory: '4Gi' } } }], { creationTimestamp: '2026-12-08T20:00:00Z' }),
    dep('quiet', [{ name: 'app', resources: { requests: { cpu: '1' } } }]),
  ], cpu, mem, NOW);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));

  it('over-provisioned frees requests across replicas', () => {
    expect(by.fat.verdict).toBe('over');
    expect(by.fat.cpu.proposed).toBe(60);
    expect(by.fat.savings.cpuMillis).toBe((2000 - 60) * 3);
    expect(by.fat.savings.memBytes).toBe((4 * Gi - 128 * Mi) * 3);
  });
  it('under when the request is below p95, and the memory limit is raised when p95 nears it', () => {
    expect(by.tight.verdict).toBe('under');
    expect(by.tight.memoryLimit.proposed).toBe(Math.ceil((900 * Mi * 1.25) / (64 * Mi)) * 64 * Mi);
    expect(by.tight.savings.cpuMillis).toBeLessThan(0);
  });
  it('unset, ok, too new and no data', () => {
    expect(by.bare.verdict).toBe('unset');
    expect(by.fine.verdict).toBe('ok');
    expect(by.new.verdict).toBe('too_new');
    expect(by.new.savings).toEqual({ cpuMillis: 0, memBytes: 0 });
    expect(by.quiet.verdict).toBe('no_data');
  });
  it('sorts the worst first: under, unset, over, ok, no data, too new', () => {
    expect(rows.map((r) => r.verdict)).toEqual(['under', 'unset', 'over', 'ok', 'no_data', 'too_new']);
  });
});

describe('rightSizePatch', () => {
  const w = dep('web', [
    { name: 'side', image: 'x' },
    { name: 'app', resources: { requests: { cpu: '2', memory: '4Gi' }, limits: { cpu: '50m', memory: '8Gi' } } },
  ]);
  const row = rightSize([w], new Map([['Deployment/shop/web/app', 0.05]]), new Map([['Deployment/shop/web/app', 100 * Mi]]), NOW).find((r) => r.container === 'app')!;

  it('replaces the container resources, guarded, lifting a CPU limit below the new request', () => {
    const p = rightSizePatch(w, row);
    expect(p).toEqual({
      method: 'PATCH', path: '/apis/apps/v1/namespaces/shop/deployments/web', patchType: 'application/json-patch+json',
      body: [
        { op: 'test', path: '/metadata/resourceVersion', value: '41' },
        { op: 'test', path: '/spec/template/spec/containers/1/name', value: 'app' },
        { op: 'replace', path: '/spec/template/spec/containers/1/resources', value: { requests: { cpu: '60m', memory: '128Mi' }, limits: { cpu: '60m', memory: '8Gi' } } },
      ],
    });
    expect(rightSizePatch(w, row, true).path).toMatch(/\?dryRun=All$/);
  });
  it('adds resources where the container has none', () => {
    const bare = dep('b', [{ name: 'app' }]);
    const r = rightSize([bare], new Map([['Deployment/shop/b/app', 0.1]]), new Map([['Deployment/shop/b/app', 50 * Mi]]), NOW)[0];
    expect((rightSizePatch(bare, r).body as Array<{ op: string }>)[2]).toEqual({ op: 'add', path: '/spec/template/spec/containers/0/resources', value: { requests: { cpu: '120m', memory: '64Mi' } } });
  });
  it('refuses when the container moved', () => {
    const moved = dep('web', [{ name: 'app' }, { name: 'side' }]);
    expect(() => rightSizePatch(moved, row)).toThrow(/moved or is gone/);
  });
});
