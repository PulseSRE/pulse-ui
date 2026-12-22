// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { PodRow, podHealthCounts } from '../PodRow';
import type { K8sResource } from '../../../engine/renderers';

afterEach(cleanup);

const pod = (name: string, phase: string, state: object, ready: boolean, restartCount = 0) => ({
  apiVersion: 'v1', kind: 'Pod',
  metadata: { name, namespace: 'payments', uid: name },
  spec: { nodeName: 'worker-1' },
  status: { phase, containerStatuses: [{ name: 'c', ready, restartCount, state }] },
}) as unknown as K8sResource;

const crash = pod('api-1', 'Running', { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s' } }, false, 23);
const healthy = pod('api-2', 'Running', { running: {} }, true);
const starting = pod('api-3', 'Pending', { waiting: { reason: 'ContainerCreating' } }, false);
const unready = pod('api-4', 'Running', { running: {} }, false);

describe('PodRow', () => {
  it('a crashlooping pod says so once, in red, and never "Running"', () => {
    render(<PodRow pod={crash} onOpen={() => {}} />);
    const chip = screen.getByText('CrashLoopBackOff');
    expect(chip.className).toMatch(/red/);
    expect(chip.title).toBe('back-off 5m0s');
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.getByText('23 restarts')).toBeDefined();
  });

  it('a healthy pod is green and opens on click', () => {
    const onOpen = vi.fn();
    render(<PodRow pod={healthy} onOpen={onOpen} />);
    expect(screen.getByText('Running').className).toMatch(/green|emerald/);
    fireEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});

describe('podHealthCounts', () => {
  it('counts by health, not phase', () => {
    const counts = Object.fromEntries(podHealthCounts([crash, healthy, starting, unready]).map((c) => [c.label, c.count]));
    expect(counts).toEqual({ running: 1, starting: 1, 'not ready': 1, failing: 1 });
  });
  it('leaves out what there is none of', () => {
    expect(podHealthCounts([healthy]).map((c) => c.label)).toEqual(['running']);
  });
});
