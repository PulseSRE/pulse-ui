// @vitest-environment jsdom
/**
 * Change image and Autoscale in the workload menu, and the HPA page section:
 * dry run before every write, the exact request, inputs refused before
 * anything is sent, RBAC-disabled items with a reason, ownership warnings,
 * and an existing autoscaler opened instead of a second one created.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { WorkloadActionMenu } from '../WorkloadActionMenu';
import { KindSections } from '../../../views/detail/KindSections';
import { useUIStore } from '../../../store/uiStore';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from './actionHarness';
import type { K8sResource } from '../../../engine/renderers';

const navigate = vi.fn();
vi.mock('../../../hooks/useNavigateTab', () => ({ useNavigateTab: () => navigate }));

const dep = (extra: Record<string, unknown> = {}) => ({
  apiVersion: 'apps/v1', kind: 'Deployment',
  metadata: { name: 'web', namespace: 'shop', uid: 'u-web', resourceVersion: '41', ...extra },
  spec: {
    replicas: 2,
    selector: { matchLabels: { app: 'web' } },
    template: { spec: { containers: [
      { name: 'app', image: 'quay.io/acme/web:1.4.2', resources: { requests: { cpu: '100m' } } },
      { name: 'sidecar', image: 'envoy:1.30' },
    ] } },
  },
}) as unknown as K8sResource;

let hpas: unknown[] = [];
let dryRunFails = false;

beforeEach(() => {
  installFetch();
  hpas = [];
  dryRunFails = false;
  navigate.mockReset();
  setAllow({ 'patch/deployments': true, 'create/horizontalpodautoscalers': true, 'patch/horizontalpodautoscalers': true, 'patch/daemonsets': true });
  useUIStore.setState({ toasts: [] } as never);
  respond((c) => {
    if (c.method === 'GET' && c.path.startsWith('/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers')) {
      return json({ kind: 'HorizontalPodAutoscalerList', apiVersion: 'autoscaling/v2', items: hpas });
    }
    if (c.method !== 'GET' && dryRunFails && c.path.includes('dryRun=All')) {
      return json({ kind: 'Status', status: 'Failure', reason: 'Invalid', code: 422, message: 'admission webhook denied the image' }, 422);
    }
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openItem(resource: K8sResource, label: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${resource.kind} ${resource.metadata.name}` }));
  const item = () => within(screen.getByRole('menu')).getByRole('menuitem', { name: label }) as HTMLButtonElement;
  await waitFor(() => expect(item().disabled).toBe(false));
  fireEvent.click(item());
  return screen.findByRole('dialog');
}

describe('Change image', () => {
  it('picks a container, dry-runs, then sends the guarded JSON Patch', async () => {
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Change image/);
    fireEvent.change(within(dialog).getByLabelText('Container'), { target: { value: 'sidecar' } });
    fireEvent.change(within(dialog).getByLabelText('New image'), { target: { value: 'envoy:1.31' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change image' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    const body = [
      { op: 'test', path: '/metadata/resourceVersion', value: '41' },
      { op: 'test', path: '/spec/template/spec/containers/1/name', value: 'sidecar' },
      { op: 'test', path: '/spec/template/spec/containers/1/image', value: 'envoy:1.30' },
      { op: 'replace', path: '/spec/template/spec/containers/1/image', value: 'envoy:1.31' },
    ];
    expect(writes()[0]).toMatchObject({ method: 'PATCH', path: '/apis/apps/v1/namespaces/shop/deployments/web?dryRun=All', contentType: 'application/json-patch+json', body });
    expect(writes()[1]).toMatchObject({ method: 'PATCH', path: '/apis/apps/v1/namespaces/shop/deployments/web', body });
  });

  it('refuses the image it already runs and a malformed reference, and warns on :latest', async () => {
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Change image/);
    const confirm = within(dialog).getByRole('button', { name: 'Change image' }) as HTMLButtonElement;
    expect(within(dialog).getByText('This is the image it already runs')).toBeTruthy();
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('New image'), { target: { value: 'web 2' } });
    expect(within(dialog).getByText(/no spaces/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('New image'), { target: { value: 'quay.io/acme/web:latest' } });
    expect(within(dialog).getByRole('alert').textContent).toMatch(/:latest can change under you/);
    expect(confirm.disabled).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it('a refused dry run sends nothing real and shows why', async () => {
    dryRunFails = true;
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Change image/);
    fireEvent.change(within(dialog).getByLabelText('New image'), { target: { value: 'quay.io/acme/web:1.5.0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change image' }));
    expect(await within(dialog).findByText(/Change image failed: .*admission webhook denied the image/)).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });

  it('says Argo CD will change it back when the workload is tracked', async () => {
    const d = dep({ annotations: { 'argocd.argoproj.io/tracking-id': 'shop-app:apps/Deployment:shop/web' } });
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Change image/);
    expect(dialog.textContent).toMatch(/Argo CD application shop-app tracks it/);
  });

  it('is disabled with a reason without patch permission', async () => {
    setAllow({ 'patch/deployments': false });
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Deployment web' }));
    const item = within(screen.getByRole('menu')).getByRole('menuitem', { name: /Change image/ }) as HTMLButtonElement;
    await waitFor(() => expect(item.disabled).toBe(true));
    expect(item.title).toMatch(/permission/);
  });

  it('is offered on a DaemonSet too', async () => {
    const ds = { ...dep(), kind: 'DaemonSet' } as unknown as K8sResource;
    renderWithProviders(<WorkloadActionMenu resource={ds} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for DaemonSet web' }));
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Change image/ })).toBeTruthy();
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /Autoscale/ })).toBeNull();
  });
});

describe('Autoscale', () => {
  it('creates a CPU HPA after a dry run, and warns about containers without CPU requests', async () => {
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Autoscale…/);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/sidecar has no CPU request/);
    fireEvent.change(within(dialog).getByLabelText('Maximum replicas'), { target: { value: '8' } });
    fireEvent.change(within(dialog).getByLabelText('Target CPU utilization (%)'), { target: { value: '60' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create autoscaler' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toBe('/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers?dryRun=All');
    expect(writes()[1]).toMatchObject({
      method: 'POST', path: '/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers',
      body: { spec: { minReplicas: 2, maxReplicas: 8, scaleTargetRef: { kind: 'Deployment', name: 'web' }, metrics: [{ resource: { target: { averageUtilization: 60 } } }] } },
    });
  });

  it('refuses a maximum below the minimum and a target outside 1–100', async () => {
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    const dialog = await openItem(d, /Autoscale…/);
    fireEvent.change(within(dialog).getByLabelText('Maximum replicas'), { target: { value: '1' } });
    expect(within(dialog).getByText('Maximum must be at least the minimum')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Maximum replicas'), { target: { value: '4' } });
    fireEvent.change(within(dialog).getByLabelText('Target CPU utilization (%)'), { target: { value: '150' } });
    expect(within(dialog).getByText('Between 1 and 100')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Create autoscaler' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('with an existing autoscaler it opens that one instead of creating another', async () => {
    hpas = [{ metadata: { name: 'web-hpa', namespace: 'shop' }, spec: { scaleTargetRef: { kind: 'Deployment', name: 'web' }, minReplicas: 2, maxReplicas: 5 } }];
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Deployment web' }));
    const item = await within(screen.getByRole('menu')).findByRole('menuitem', { name: 'Autoscaling (web-hpa)' });
    fireEvent.click(item);
    expect(navigate).toHaveBeenCalledWith('/r/autoscaling~v2~horizontalpodautoscalers/shop/web-hpa', 'web-hpa');
    expect(writes()).toHaveLength(0);
  });

  it('is disabled with a reason without permission to create autoscalers', async () => {
    setAllow({ 'patch/deployments': true, 'create/horizontalpodautoscalers': false });
    const d = dep();
    renderWithProviders(<WorkloadActionMenu resource={d} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Deployment web' }));
    const item = within(screen.getByRole('menu')).getByRole('menuitem', { name: /Autoscale…/ }) as HTMLButtonElement;
    await waitFor(() => expect(item.disabled).toBe(true));
  });
});

describe('HPA page', () => {
  const hpa = (status: Record<string, unknown>) => ({
    apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler',
    metadata: { name: 'web', namespace: 'shop', resourceVersion: '3' },
    spec: { minReplicas: 2, maxReplicas: 6, scaleTargetRef: { kind: 'Deployment', name: 'web' }, metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } } }] },
    status,
  }) as unknown as K8sResource;

  it('shows current vs target and says when it is held at its maximum', () => {
    renderWithProviders(<KindSections resource={hpa({
      currentReplicas: 6, desiredReplicas: 6,
      currentMetrics: [{ type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: 140 } } }],
      conditions: [{ type: 'ScalingLimited', status: 'True', reason: 'TooManyReplicas' }],
    })} go={vi.fn()} />);
    expect(screen.getByText(/6 replicas now/)).toBeTruthy();
    expect(screen.getByText('140%')).toBeTruthy();
    expect(screen.getByText('70%')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Held at its maximum of 6/);
  });

  it('a metric it cannot compute is "not reported", with the failing condition', () => {
    renderWithProviders(<KindSections resource={hpa({
      currentReplicas: 2,
      conditions: [{ type: 'ScalingActive', status: 'False', reason: 'FailedGetResourceMetric', message: 'missing request for cpu' }],
    })} go={vi.fn()} />);
    expect(screen.getByText('not reported')).toBeTruthy();
    expect(screen.getByText(/ScalingActive is False \(FailedGetResourceMetric\): missing request for cpu/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
