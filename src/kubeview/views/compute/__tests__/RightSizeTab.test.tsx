// @vitest-environment jsdom
/**
 * Compute › Right-size: actionable rows first, the rest behind Show all;
 * Apply dry-runs then sends the guarded patch; a failed usage read is an
 * error (never "about right"); remote clusters and missing RBAC say so.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';

const Mi = 1024 * 1024;
let metricsOk = true;
let promFails = false;
vi.mock('../../../hooks/useClusterBase', async (orig) => ({ ...(await orig<object>()), useMetricsAvailable: () => metricsOk }));
vi.mock('../../../components/metrics/prometheus', async (orig) => ({
  ...(await orig<object>()),
  queryInstant: async (q: string) => {
    if (promFails) throw new Error('Prometheus is unreachable');
    const cpu = q.includes('container_cpu_usage_seconds_total');
    return [
      { metric: { namespace: 'shop', pod: 'fat-7d9-a', container: 'app' }, value: cpu ? 0.05 : 100 * Mi },
      { metric: { namespace: 'shop', pod: 'fine-5c4-a', container: 'app' }, value: cpu ? 0.2 : 200 * Mi },
      { metric: { namespace: 'pay', pod: 'tight-0', container: 'pg' }, value: cpu ? 0.6 : 900 * Mi },
    ];
  },
}));

const navigate = vi.fn();
vi.mock('../../../hooks/useNavigateTab', () => ({ useNavigateTab: () => navigate }));

const { RightSizeTab } = await import('../RightSizeTab');

const OLD = '2026-11-01T00:00:00Z';
const d = (ns: string, name: string, kind: string, resources: unknown) => ({
  apiVersion: 'apps/v1', kind,
  metadata: { name, namespace: ns, resourceVersion: '7', creationTimestamp: OLD },
  spec: { replicas: 2, template: { spec: { containers: [{ name: kind === 'StatefulSet' ? 'pg' : 'app', resources }] } } },
});

beforeEach(() => {
  installFetch();
  metricsOk = true;
  promFails = false;
  setAllow({ 'patch/deployments': true, 'patch/statefulsets': true });
  respond((c) => {
    const list = (kind: string, items: unknown[]) => json({ kind: `${kind}List`, apiVersion: 'v1', items });
    if (c.method === 'GET' && c.path === '/apis/apps/v1/deployments') return list('Deployment', [
      d('shop', 'fat', 'Deployment', { requests: { cpu: '2', memory: '4Gi' } }),
      d('shop', 'fine', 'Deployment', { requests: { cpu: '300m', memory: '256Mi' } }),
    ]);
    if (c.method === 'GET' && c.path === '/apis/apps/v1/statefulsets') return list('StatefulSet', [d('pay', 'tight', 'StatefulSet', { requests: { cpu: '500m', memory: '512Mi' } })]);
    if (c.method === 'GET' && c.path === '/apis/apps/v1/daemonsets') return list('DaemonSet', []);
    if (c.method === 'GET' && c.path === '/apis/apps/v1/replicasets') return list('ReplicaSet', [
      { metadata: { name: 'fat-7d9', namespace: 'shop', ownerReferences: [{ kind: 'Deployment', name: 'fat', controller: true }] } },
      { metadata: { name: 'fine-5c4', namespace: 'shop', ownerReferences: [{ kind: 'Deployment', name: 'fine', controller: true }] } },
    ]);
    if (c.method === 'GET' && c.path === '/api/v1/pods') return list('Pod', [
      { metadata: { name: 'fat-7d9-a', namespace: 'shop', ownerReferences: [{ kind: 'ReplicaSet', name: 'fat-7d9', controller: true }] } },
      { metadata: { name: 'fine-5c4-a', namespace: 'shop', ownerReferences: [{ kind: 'ReplicaSet', name: 'fine-5c4', controller: true }] } },
      { metadata: { name: 'tight-0', namespace: 'pay', ownerReferences: [{ kind: 'StatefulSet', name: 'tight', controller: true }] } },
    ]);
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Right-size tab', () => {
  it('lists what to change, worst first, and hides "about right" until Show all', async () => {
    renderWithProviders(<RightSizeTab />);
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/pay\/tight.*Under-requested/),
      expect.stringMatching(/shop\/fat.*Over-provisioned/),
    ]);
    expect(screen.getByText(/2 containers to change · applying the over-provisioned ones frees/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show all'));
    expect(within(screen.getByRole('table')).getByText('About right')).toBeTruthy();
  });

  it('Apply shows the diff, dry-runs, then sends the guarded patch', async () => {
    renderWithProviders(<RightSizeTab />);
    const row = (await screen.findByText('fat')).closest('tr')!;
    const apply = within(row).getByRole('button', { name: /Apply/ });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('requests.cpu')).toBeTruthy();
    expect(within(dialog).getByText('60m')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    const body = [
      { op: 'test', path: '/metadata/resourceVersion', value: '7' },
      { op: 'test', path: '/spec/template/spec/containers/0/name', value: 'app' },
      { op: 'replace', path: '/spec/template/spec/containers/0/resources', value: { requests: { cpu: '60m', memory: '128Mi' } } },
    ];
    expect(writes()[0]).toMatchObject({ method: 'PATCH', path: '/apis/apps/v1/namespaces/shop/deployments/fat?dryRun=All', body });
    expect(writes()[1]).toMatchObject({ method: 'PATCH', path: '/apis/apps/v1/namespaces/shop/deployments/fat', body });
  });

  it('filters by namespace or name', async () => {
    renderWithProviders(<RightSizeTab />);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Filter by namespace or name'), { target: { value: 'pay' } });
    expect(screen.queryByText('fat')).toBeNull();
    expect(screen.getByText('tight')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter by namespace or name'), { target: { value: 'nothing' } });
    expect(screen.getByText('Nothing matches the filter.')).toBeTruthy();
  });

  it('a failed usage read is an error, never "about right"', async () => {
    promFails = true;
    renderWithProviders(<RightSizeTab />);
    expect(await screen.findByText('Right-sizing could not be computed')).toBeTruthy();
    expect(screen.queryByText('About right')).toBeNull();
  });

  it('a remote cluster says usage is not available', () => {
    metricsOk = false;
    renderWithProviders(<RightSizeTab />);
    expect(screen.getAllByText(/Usage for right-sizing/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('without patch permission Apply is disabled with the reason', async () => {
    setAllow({ 'patch/deployments': false, 'patch/statefulsets': true });
    renderWithProviders(<RightSizeTab />);
    const row = (await screen.findByText('fat')).closest('tr')!;
    const apply = within(row).getByRole('button', { name: /Apply/ });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(true));
    expect(apply.getAttribute('title')).toMatch(/permission to change Deployments in shop/);
  });

  it('a workload name opens its detail page', async () => {
    renderWithProviders(<RightSizeTab />);
    fireEvent.click(await screen.findByRole('button', { name: /shop\/fat/ }));
    expect(navigate).toHaveBeenCalledWith('/r/apps~v1~deployments/shop/fat', 'fat');
    fireEvent.click(screen.getByRole('button', { name: /pay\/tight/ }));
    expect(navigate).toHaveBeenLastCalledWith('/r/apps~v1~statefulsets/pay/tight', 'tight');
  });
});
