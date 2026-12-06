import { describe, it, expect } from 'vitest';
import {
  conditionBands, diskBreakdown, evictionPlan, looksLikeListing, nodeHeadline, nodeLogPaths, topPods,
  type PodLike, type StatsSummary,
} from '../nodeHealth';

const GB = 1e9;

const pods: PodLike[] = [
  {
    metadata: { name: 'report-builder-q2x9k', namespace: 'shop', uid: 'u1', labels: { app: 'report' }, ownerReferences: [{ kind: 'ReplicaSet', name: 'report-builder-6d8f9', controller: true }] },
    spec: { volumes: [{ name: 'scratch', emptyDir: {} }, { name: 'shm', emptyDir: { medium: 'Memory' } }], containers: [{ name: 'main' }] },
  },
  {
    metadata: { name: 'api-m4n2p', namespace: 'payments', uid: 'u2', labels: { app: 'api' } },
    spec: { volumes: [{ name: 'tmp', emptyDir: {} }], containers: [{ name: 'api', resources: { limits: { 'ephemeral-storage': '5000000000' } } }] },
  },
];

const summary: StatsSummary = {
  node: { fs: { usedBytes: 109 * GB, capacityBytes: 120 * GB }, runtime: { imageFs: { usedBytes: 61 * GB, capacityBytes: 120 * GB } } },
  pods: [
    {
      podRef: { name: 'report-builder-q2x9k', namespace: 'shop' },
      cpu: { usageNanoCores: 310e6 }, memory: { workingSetBytes: 1.2 * GB },
      containers: [{ name: 'main', rootfs: { usedBytes: 1 * GB }, logs: { usedBytes: 0.4 * GB } }],
      volume: [{ name: 'scratch', usedBytes: 22 * GB }, { name: 'shm', usedBytes: 5 * GB }],
      'ephemeral-storage': { usedBytes: 23.4 * GB },
    },
    {
      podRef: { name: 'api-m4n2p', namespace: 'payments' },
      cpu: { usageNanoCores: 120e6 }, memory: { workingSetBytes: 0.4 * GB },
      containers: [{ name: 'api', rootfs: { usedBytes: 0.1 * GB }, logs: { usedBytes: 2.4 * GB } }],
      volume: [{ name: 'tmp', usedBytes: 2.1 * GB }],
      'ephemeral-storage': { usedBytes: 4.6 * GB },
    },
  ],
};

describe('diskBreakdown', () => {
  it('attributes images, disk-backed emptyDir, logs and layers; the rest is not attributed', () => {
    const d = diskBreakdown(summary, pods)!;
    const by = Object.fromEntries(d.rows.map((r) => [r.kind, r]));
    expect(by.images.bytes).toBe(61 * GB);
    // The memory-backed shm volume is not disk.
    expect(by.emptyDir.bytes).toBeCloseTo(24.1 * GB);
    expect(by.emptyDir.biggest[0]).toEqual({ label: 'shop/report-builder-q2x9k', bytes: 22 * GB });
    expect(by.logs.bytes).toBeCloseTo(2.8 * GB);
    expect(by.unattributed.bytes).toBeCloseTo((109 - 61 - 24.1 - 2.8 - 1.1) * GB);
    expect(by.unattributed.note).toMatch(/du/);
  });

  it('a separate image filesystem is noted and not counted against root disk', () => {
    const s = { ...summary, node: { ...summary.node, runtime: { imageFs: { usedBytes: 61 * GB, capacityBytes: 500 * GB } } } };
    const d = diskBreakdown(s, pods)!;
    expect(d.rows.find((r) => r.kind === 'images')!.note).toMatch(/separate image filesystem/);
    expect(d.rows.find((r) => r.kind === 'unattributed')!.bytes).toBeCloseTo((109 - 24.1 - 2.8) * GB);
  });

  it('returns null without node fs stats', () => {
    expect(diskBreakdown({ node: {} }, pods)).toBeNull();
  });
});

describe('topPods', () => {
  it('sorts by the chosen column and reads storage limits from the spec', () => {
    const rows = topPods(summary, pods, 'ephemeral');
    expect(rows.map((r) => r.name)).toEqual(['report-builder-q2x9k', 'api-m4n2p']);
    expect(rows[0]).toMatchObject({ emptyDir: 22 * GB, cpuMilli: 310, storageLimit: null });
    expect(rows[1].storageLimit).toBe(5 * GB);
    expect(topPods(summary, pods, 'cpu')[0].name).toBe('report-builder-q2x9k');
  });
});

describe('nodeHeadline', () => {
  it('names the pressure condition and when it started', () => {
    expect(nodeHeadline([
      { type: 'Ready', status: 'True' },
      { type: 'DiskPressure', status: 'True', lastTransitionTime: '2026-12-05T14:02:00Z' },
    ])).toEqual({ text: 'DiskPressure', since: '2026-12-05T14:02:00Z', bad: true });
  });
  it('NotReady wins over pressure; Unknown says the node stopped reporting', () => {
    expect(nodeHeadline([{ type: 'Ready', status: 'Unknown' }, { type: 'DiskPressure', status: 'True' }]).text).toMatch(/Not reporting/);
  });
  it('healthy is Ready', () => {
    expect(nodeHeadline([{ type: 'Ready', status: 'True' }]).bad).toBe(false);
  });
});

describe('conditionBands', () => {
  it('turns 1/0 samples into intervals and closes a band on a gap', () => {
    const b = conditionBands([{ metric: { condition: 'DiskPressure' }, values: [[0, '0'], [300, '1'], [600, '1'], [900, '0'], [1200, '1'], [3000, '1']] }], 300);
    expect(b.DiskPressure).toEqual([{ from: 300, to: 600 }, { from: 1200, to: 1200 }, { from: 3000, to: 3000 }]);
  });
});

describe('evictionPlan', () => {
  it('names the controller, the scratch data lost and matching PDBs', () => {
    const plan = evictionPlan(pods[0], 22 * GB, [
      { metadata: { name: 'report-pdb' }, spec: { selector: { matchLabels: { app: 'report' } } } },
      { metadata: { name: 'other' }, spec: { selector: { matchLabels: { app: 'x' } } } },
    ]);
    expect(plan).toEqual({ recreatedBy: 'ReplicaSet report-builder-6d8f9', emptyDirBytes: 22 * GB, pdbs: ['report-pdb'] });
  });
  it('a bare pod is not recreated', () => {
    expect(evictionPlan(pods[1], 0, []).recreatedBy).toBeNull();
  });
});

describe('node logs', () => {
  it('tries the OpenShift journal filter, then NodeLogQuery', () => {
    const [a, b] = nodeLogPaths('worker-3', 'kubelet', 30, Date.parse('2026-12-05T14:30:00Z'));
    expect(a).toBe('/api/v1/nodes/worker-3/proxy/logs/journal?unit=kubelet&since=-30m');
    expect(b).toBe('/api/v1/nodes/worker-3/proxy/logs/?query=kubelet&sinceTime=2026-12-05T14%3A00%3A00.000Z');
  });
  it('recognises a directory listing', () => {
    expect(looksLikeListing('<pre>\n<a href="system@x.journal">')).toBe(true);
    expect(looksLikeListing('Dec 05 14:01:12 worker-3 kubenswrapper[2211]: I1205 image_gc_manager')).toBe(false);
  });
});
