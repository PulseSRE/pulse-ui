// @vitest-environment jsdom
/**
 * PVC page: "full in" from a 7-day fit, Expand prefilled with the suggested
 * size, snapshots with Snapshot now / Restore to new PVC (dry run first),
 * attachment, and honest empty states.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';
import type { K8sResource } from '../../../engine/renderers';

const GI = 1024 ** 3;
let usedSeries: Array<[number, string]> = [];
let capacity: number | null = 50 * GI;
let metricsLocal = true;
let classDriver = 'ebs.csi.aws.com';
vi.mock('../../../components/metrics/prometheus', async (orig) => ({
  ...(await orig<object>()),
  metricsAvailableFor: () => metricsLocal,
  queryRange: async () => (usedSeries.length ? [{ metric: {}, values: usedSeries }] : []),
  queryInstant: async (q: string) => (q.includes('capacity') ? (capacity === null ? [] : [{ metric: {}, value: capacity }]) : [{ metric: {}, value: 0.04 }]),
}));
vi.mock('../../../components/metrics/MetricsChart', () => ({
  MetricsChart: ({ series }: { series: Array<{ id: string }> }) => <div data-testid="chart">{series.map((s) => s.id).join(',')}</div>,
}));

const { KindSections } = await import('../KindSections');

const pvc = {
  apiVersion: 'v1', kind: 'PersistentVolumeClaim',
  metadata: { name: 'data-pg-0', namespace: 'payments', uid: 'u1', resourceVersion: '5' },
  spec: { storageClassName: 'gp3', volumeName: 'pv-1', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '50Gi' } } },
  status: { phase: 'Bound' },
} as unknown as K8sResource;

let snapshotsApi = true;
beforeEach(() => {
  installFetch();
  snapshotsApi = true;
  const now = Math.floor(Date.now() / 3_600_000) * 3600;
  // 7 days at 2.3 Gi/day, ending at 43.1 Gi.
  usedSeries = Array.from({ length: 7 * 24 + 1 }, (_, i) => [now - 7 * 86_400 + i * 3600, String((27 + 2.3 * (i / 24)) * GI)] as [number, string]);
  capacity = 50 * GI;
  metricsLocal = true;
  classDriver = 'ebs.csi.aws.com';
  setAllow({ 'patch/persistentvolumeclaims': true, 'create/volumesnapshots': true, 'create/persistentvolumeclaims': true });
  respond((c) => {
    if (c.method === 'GET' && c.path === '/apis/storage.k8s.io/v1/storageclasses/gp3') return json({ metadata: { name: 'gp3' }, allowVolumeExpansion: true });
    if (c.method === 'GET' && c.path === '/api/v1/persistentvolumes/pv-1') return json({ metadata: { name: 'pv-1' }, spec: { csi: { driver: 'ebs.csi.aws.com' } } });
    if (c.method === 'GET' && c.path.startsWith('/apis/snapshot.storage.k8s.io/v1/namespaces/payments/volumesnapshots')) {
      if (!snapshotsApi) return json({ kind: 'Status', code: 404, message: 'not found' }, 404);
      return json({ kind: 'VolumeSnapshotList', apiVersion: 'snapshot.storage.k8s.io/v1', items: [
        { metadata: { name: 'data-pg-0-1101', creationTimestamp: '2026-11-01T02:00:00Z' }, spec: { source: { persistentVolumeClaimName: 'data-pg-0' } }, status: { readyToUse: true, restoreSize: '50Gi' } },
        { metadata: { name: 'other' }, spec: { source: { persistentVolumeClaimName: 'other-pvc' } }, status: { readyToUse: true } },
      ] });
    }
    if (c.method === 'GET' && c.path === '/apis/snapshot.storage.k8s.io/v1/volumesnapshotclasses') {
      return json({ kind: 'VolumeSnapshotClassList', apiVersion: 'snapshot.storage.k8s.io/v1', items: [{ metadata: { name: 'csi-aws-vsc', annotations: { 'snapshot.storage.kubernetes.io/is-default-class': 'true' } }, driver: classDriver }] });
    }
    if (c.method === 'GET' && c.path === '/apis/storage.k8s.io/v1/volumeattachments') {
      return json({ kind: 'VolumeAttachmentList', apiVersion: 'storage.k8s.io/v1', items: [{ metadata: { name: 'csi-3b9e' }, spec: { attacher: 'ebs.csi.aws.com', nodeName: 'worker-2', source: { persistentVolumeName: 'pv-1' } }, status: { attached: true } }] });
    }
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('PVC usage', () => {
  it('says when it fills and offers Expand prefilled with the suggestion', async () => {
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText('Full in about 3 days')).toBeTruthy();
    expect(screen.getByTestId('chart').textContent).toBe('used,proj');
    const btn = await screen.findByRole('button', { name: /Expand to 120Gi/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('New size') as HTMLInputElement).value).toBe('120Gi');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Expand' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/namespaces/payments/persistentvolumeclaims/data-pg-0', body: { spec: { resources: { requests: { storage: '120Gi' } } } } });
  });

  it('with no samples it explains instead of inventing numbers', async () => {
    usedSeries = [];
    capacity = null;
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText(/reports no usage for this claim/)).toBeTruthy();
    expect(screen.queryByText(/Full in/)).toBeNull();
  });
});

describe('PVC snapshots', () => {
  it('lists only this claim\'s snapshots and restores to a new PVC with a dry run first', async () => {
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText('data-pg-0-1101')).toBeTruthy();
    expect(screen.queryByText('other')).toBeNull();
    expect(screen.getByText(/Class csi-aws-vsc/)).toBeTruthy();
    const restore = screen.getByRole('button', { name: 'Restore to new PVC…' });
    await waitFor(() => expect((restore as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(restore);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create PVC' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toBe('/api/v1/namespaces/payments/persistentvolumeclaims?dryRun=All');
    expect(writes()[1]).toMatchObject({
      method: 'POST', path: '/api/v1/namespaces/payments/persistentvolumeclaims',
      body: { metadata: { name: 'data-pg-0-restore' }, spec: { storageClassName: 'gp3', resources: { requests: { storage: '50Gi' } }, dataSource: { kind: 'VolumeSnapshot', name: 'data-pg-0-1101' } } },
    });
  });

  it('snapshot now uses the driver\'s default class', async () => {
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    const btn = await screen.findByRole('button', { name: /Snapshot now/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take snapshot' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toContain('?dryRun=All');
    expect(writes()[1]).toMatchObject({ body: { spec: { volumeSnapshotClassName: 'csi-aws-vsc', source: { persistentVolumeClaimName: 'data-pg-0' } } } });
  });

  it('says when the snapshot API is not installed', async () => {
    snapshotsApi = false;
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText(/VolumeSnapshot API is not installed/)).toBeTruthy();
  });
});

describe('PVC attachment', () => {
  it('shows the node and attach state', async () => {
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText('worker-2')).toBeTruthy();
    expect(screen.getByText('attached')).toBeTruthy();
  });
});

describe('PVC page failure and quiet paths', () => {
  it('no snapshot class for the driver disables Snapshot now and says why', async () => {
    classDriver = 'other.csi.example.com';
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText('No VolumeSnapshotClass exists for driver ebs.csi.aws.com.')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Snapshot now/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a restore smaller than the snapshot is refused before anything is sent', async () => {
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    const restore = await screen.findByRole('button', { name: 'Restore to new PVC…' });
    await waitFor(() => expect((restore as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(restore);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Size'), { target: { value: '10Gi' } });
    expect(await within(dialog).findByText("At least the snapshot's 50Gi")).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Create PVC' }) as HTMLButtonElement).disabled).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it('a remote cluster without metrics says so', async () => {
    metricsLocal = false;
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText(/Volume metrics/)).toBeTruthy();
    expect(screen.queryByTestId('chart')).toBeNull();
  });

  it('a volume under 70% gets no expand suggestion', async () => {
    const now = Math.floor(Date.now() / 3_600_000) * 3600;
    usedSeries = Array.from({ length: 169 }, (_, i) => [now - 7 * 86_400 + i * 3600, String(10 * GI)] as [number, string]);
    renderWithProviders(<KindSections resource={pvc} go={vi.fn()} />);
    expect(await screen.findByText(/ · 20%$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Expand to \d+Gi/ })).toBeNull();
    expect(screen.queryByText(/Full in/)).toBeNull();
  });
});
