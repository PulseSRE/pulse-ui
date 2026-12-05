import { describe, expect, it } from 'vitest';
import { daysAt, fitGrowth, giQuantity, restoreRequest, snapshotClassFor, snapshotRequest, suggestSize } from '../pvcUsage';

const GI = 1024 ** 3;
const DAY = 86_400;
const now = 1_800_000_000;

/** One sample per hour for `days`, growing `perDay` from `start`. */
function series(days: number, start: number, perDay: number) {
  return Array.from({ length: days * 24 + 1 }, (_, i) => ({ t: now - days * DAY + i * 3600, v: start + perDay * (i / 24) }));
}

describe('fitGrowth', () => {
  it('measures a steady rate and projects when the volume is full', () => {
    const g = fitGrowth(series(7, 27 * GI, 2.3 * GI), 50 * GI, now);
    expect(g.perDay! / GI).toBeCloseTo(2.3, 3);
    // 27 + 16.1 = 43.1 used; 6.9 Gi left at 2.3/day = 3 days.
    expect((g.fullAt! - now) / DAY).toBeCloseTo(3, 1);
    expect(g.why).toBeNull();
  });

  it('only fits the last 7 days', () => {
    const old = series(14, 0, 5 * GI).filter((s) => s.t < now - 7 * DAY);
    const recent = series(7, 35 * GI, 1 * GI);
    expect(fitGrowth([...old, ...recent], 100 * GI, now).perDay! / GI).toBeCloseTo(1, 3);
  });

  it('says why there is no projection: too few samples, flat, shrinking', () => {
    expect(fitGrowth(series(0, 1, 0), 10, now).why).toMatch(/Less than a day/);
    expect(fitGrowth(series(7, 5 * GI, 0), 10 * GI, now).fullAt).toBeNull();
    expect(fitGrowth(series(7, 5 * GI, -GI / 10), 10 * GI, now).why).toMatch(/not growing/);
  });
});

describe('suggestSize', () => {
  it('lasts about 30 days, at least doubles, rounded to 10Gi', () => {
    // 43.1 used + 2.3*30 = 112.1 → 120Gi; doubling 50 → 100 is smaller.
    expect(suggestSize(50 * GI, 43.1 * GI, 2.3 * GI)).toBe(120 * GI);
    expect(suggestSize(50 * GI, 20 * GI, 0.1 * GI)).toBe(100 * GI);
    expect(suggestSize(4 * GI, 3 * GI, 0.01 * GI)).toBe(8 * GI);
    expect(suggestSize(50 * GI, 43 * GI, null)).toBeNull();
  });
  it('daysAt and giQuantity', () => {
    expect(daysAt(100 * GI, 43.1 * GI, 2.3 * GI)).toBeCloseTo(24.7, 1);
    expect(daysAt(100 * GI, 43 * GI, null)).toBeNull();
    expect(giQuantity(120 * GI)).toBe('120Gi');
  });
});

describe('snapshotClassFor', () => {
  const c = (name: string, driver: string, def = false) => ({ metadata: { name, annotations: def ? { 'snapshot.storage.kubernetes.io/is-default-class': 'true' } : {} }, driver });
  it('prefers the default for the driver, then the only one', () => {
    expect(snapshotClassFor([c('a', 'ebs'), c('b', 'ebs', true)], 'ebs').name).toBe('b');
    expect(snapshotClassFor([c('a', 'ebs'), c('x', 'gce')], 'ebs').name).toBe('a');
  });
  it('explains when there is none or it is ambiguous', () => {
    expect(snapshotClassFor([], 'ebs').why).toMatch(/No VolumeSnapshotClass/);
    expect(snapshotClassFor([c('a', 'ebs'), c('b', 'ebs')], 'ebs').why).toMatch(/none is marked default/);
    expect(snapshotClassFor([c('a', 'ebs')], undefined).why).toMatch(/not a CSI volume/);
  });
});

describe('requests', () => {
  it('snapshot and restore bodies, with dry run on the path', () => {
    expect(snapshotRequest('pay', 'data', 'data-1', 'csi', true)).toMatchObject({
      method: 'POST', path: '/apis/snapshot.storage.k8s.io/v1/namespaces/pay/volumesnapshots?dryRun=All',
      body: { spec: { volumeSnapshotClassName: 'csi', source: { persistentVolumeClaimName: 'data' } } },
    });
    expect(restoreRequest('pay', 'data-1', 'data-copy', '50Gi', 'gp3', ['ReadWriteOnce'])).toMatchObject({
      path: '/api/v1/namespaces/pay/persistentvolumeclaims',
      body: { metadata: { name: 'data-copy' }, spec: { storageClassName: 'gp3', resources: { requests: { storage: '50Gi' } }, dataSource: { kind: 'VolumeSnapshot', name: 'data-1', apiGroup: 'snapshot.storage.k8s.io' } } },
    });
  });
});
