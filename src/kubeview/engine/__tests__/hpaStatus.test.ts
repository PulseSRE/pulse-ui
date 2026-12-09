/** HPA status: current vs target per metric, held at maximum, and failing conditions. */
import { describe, it, expect } from 'vitest';
import { hpaHealth, hpaMetrics, type HpaLike } from '../hpaStatus';

const base: HpaLike = {
  metadata: { name: 'web' },
  spec: {
    minReplicas: 2, maxReplicas: 6,
    metrics: [
      { type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } } },
      { type: 'Pods', pods: { metric: { name: 'http_requests' }, target: { averageValue: '100' } } },
      { type: 'External', external: { metric: { name: 'queue_depth' }, target: { value: '30' } } },
    ],
  },
  status: {
    currentReplicas: 6, desiredReplicas: 6,
    currentMetrics: [
      { type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: 140 } } },
      { type: 'Pods', pods: { metric: { name: 'http_requests' }, current: { averageValue: '80' } } },
    ],
    conditions: [
      { type: 'AbleToScale', status: 'True', reason: 'ReadyForNewScale' },
      { type: 'ScalingActive', status: 'True', reason: 'ValidMetricFound' },
      { type: 'ScalingLimited', status: 'True', reason: 'TooManyReplicas', message: 'the desired replica count is more than the maximum replica count' },
    ],
  },
};

describe('hpaMetrics', () => {
  it('pairs each target with its current value, by type and name', () => {
    expect(hpaMetrics(base)).toEqual([
      { label: 'cpu utilization', current: '140%', target: '70%', ratio: 2 },
      { label: 'http_requests per pod', current: '80', target: '100', ratio: 0.8 },
      { label: 'queue_depth (external)', current: null, target: '30', ratio: null },
    ]);
  });
  it('a metric with no current value is not reported, never 0', () => {
    const rows = hpaMetrics({ ...base, status: { ...base.status, currentMetrics: null } });
    expect(rows.every((r) => r.current === null && r.ratio === null)).toBe(true);
  });
});

describe('hpaHealth', () => {
  it('flags an autoscaler held at its maximum that wants more', () => {
    expect(hpaHealth(base)).toMatchObject({ current: 6, desired: 6, min: 2, max: 6, atMaxWantingMore: true, problems: [] });
  });
  it('at the maximum but not limited is fine', () => {
    const h = hpaHealth({ ...base, status: { ...base.status, conditions: [{ type: 'ScalingLimited', status: 'False' }] } });
    expect(h.atMaxWantingMore).toBe(false);
  });
  it('reports AbleToScale or ScalingActive False with the reason', () => {
    const h = hpaHealth({ ...base, status: { currentReplicas: 2, conditions: [{ type: 'ScalingActive', status: 'False', reason: 'FailedGetResourceMetric', message: 'missing request for cpu' }] } });
    expect(h.problems).toEqual([{ type: 'ScalingActive', reason: 'FailedGetResourceMetric', message: 'missing request for cpu' }]);
  });
  it('a new HPA without status reports nothing yet', () => {
    expect(hpaHealth({ metadata: { name: 'x' }, spec: { maxReplicas: 3 } })).toMatchObject({ current: null, desired: null, min: 1, max: 3, atMaxWantingMore: false });
  });
});
