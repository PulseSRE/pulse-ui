// @vitest-environment jsdom
/**
 * Backups (OADP): not installed and not configured say what fixes it; Back up
 * and Restore dry-run first and send the exact objects; an unusable location
 * or unfinished backup disables the action with the reason; a failed read is
 * an error.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../components/workloads/__tests__/actionHarness';
import { useUIStore } from '../../store/uiStore';

const navigate = vi.fn();
vi.mock('../../hooks/useNavigateTab', () => ({ useNavigateTab: () => navigate }));

const { default: BackupsView } = await import('../BackupsView');

let dpa: 'missing-crd' | 'none' | 'present' = 'present';
let bslPhase = 'Available';
let backupsForbidden = false;

beforeEach(() => {
  installFetch();
  navigate.mockReset();
  dpa = 'present';
  bslPhase = 'Available';
  backupsForbidden = false;
  useUIStore.setState({ selectedNamespace: 'shop' } as never);
  setAllow({ 'create/backups': true, 'create/restores': true });
  respond((c) => {
    const list = (items: unknown[]) => json({ kind: 'List', apiVersion: 'v1', items });
    if (c.method === 'GET' && c.path === '/apis/oadp.openshift.io/v1alpha1/dataprotectionapplications') {
      if (dpa === 'missing-crd') return json({ kind: 'Status', status: 'Failure', reason: 'NotFound', code: 404, message: 'the server could not find the requested resource' }, 404);
      return list(dpa === 'none' ? [] : [{ metadata: { name: 'dpa', namespace: 'openshift-adp' } }]);
    }
    if (c.method === 'GET' && c.path === '/apis/velero.io/v1/namespaces/openshift-adp/backupstoragelocations') {
      return list([{ metadata: { name: 'main' }, spec: { default: true, provider: 'aws', objectStorage: { bucket: 'pulse-bk' } }, status: { phase: bslPhase, message: bslPhase === 'Available' ? undefined : 'access denied' } }]);
    }
    if (c.method === 'GET' && c.path === '/apis/velero.io/v1/namespaces/openshift-adp/backups') {
      if (backupsForbidden) return json({ kind: 'Status', status: 'Failure', reason: 'Forbidden', code: 403, message: 'backups.velero.io is forbidden' }, 403);
      return list([
        { metadata: { name: 'shop-done', creationTimestamp: '2026-12-08T00:00:00Z' }, spec: { includedNamespaces: ['shop'], storageLocation: 'main' }, status: { phase: 'Completed', startTimestamp: '2026-12-08T00:00:00Z' } },
        { metadata: { name: 'shop-running', creationTimestamp: '2026-12-09T00:00:00Z' }, spec: { includedNamespaces: ['shop'] }, status: { phase: 'InProgress', progress: { itemsBackedUp: 12, totalItems: 40 } } },
      ]);
    }
    if (c.method === 'GET' && c.path === '/apis/velero.io/v1/namespaces/openshift-adp/restores') return list([]);
    if (c.method === 'POST') return json({ ...c.body }, 201);
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Backups', () => {
  it('without OADP it says so and links to Operators', async () => {
    dpa = 'missing-crd';
    renderWithProviders(<BackupsView />);
    expect(await screen.findByText('OADP is not installed on this cluster.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Install OADP from Operators' }));
    expect(navigate).toHaveBeenCalledWith('/operators?q=oadp', 'Operators');
  });

  it('with OADP but no DataProtectionApplication it points at creating one', async () => {
    dpa = 'none';
    renderWithProviders(<BackupsView />);
    expect(await screen.findByText(/no DataProtectionApplication/)).toBeTruthy();
  });

  it('lists the location and backups with progress', async () => {
    renderWithProviders(<BackupsView />);
    expect(await screen.findByText('main (default): Available')).toBeTruthy();
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows[0].textContent).toMatch(/shop-running.*InProgress 12\/40/);
    expect(rows[1].textContent).toMatch(/shop-done.*Completed/);
  });

  it('Back up dry-runs, then creates the Backup in the OADP namespace', async () => {
    renderWithProviders(<BackupsView />);
    const btn = await screen.findByRole('button', { name: 'Back up namespaces…' });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('Namespaces') as HTMLInputElement).value).toBe('shop');
    fireEvent.change(within(dialog).getByLabelText('Backup name'), { target: { value: 'shop-nightly' } });
    fireEvent.change(within(dialog).getByLabelText('Volumes'), { target: { value: 'filesystem' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back up' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toBe('/apis/velero.io/v1/namespaces/openshift-adp/backups?dryRun=All');
    expect(writes()[1]).toMatchObject({
      method: 'POST', path: '/apis/velero.io/v1/namespaces/openshift-adp/backups',
      body: { kind: 'Backup', metadata: { name: 'shop-nightly', namespace: 'openshift-adp' }, spec: { includedNamespaces: ['shop'], storageLocation: 'main', ttl: '720h', defaultVolumesToFsBackup: true, snapshotVolumes: false } },
    });
  });

  it('with no Available location Back up is disabled and says why', async () => {
    bslPhase = 'Unavailable';
    renderWithProviders(<BackupsView />);
    expect(await screen.findByText(/main \(default\): Unavailable — access denied/)).toBeTruthy();
    const btn = screen.getByRole('button', { name: 'Back up namespaces…' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('No backup location is Available');
  });

  it('Restore into a new namespace maps it; an unfinished backup cannot be restored', async () => {
    renderWithProviders(<BackupsView />);
    const table = await screen.findByRole('table');
    const running = within(table).getByText('shop-running').closest('tr')!;
    expect((within(running).getByRole('button', { name: /Restore/ }) as HTMLButtonElement).disabled).toBe(true);
    const done = within(table).getByText('shop-done').closest('tr')!;
    const btn = within(done).getByRole('button', { name: /Restore/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('Into namespace') as HTMLInputElement).value).toBe('shop-restored');
    fireEvent.change(within(dialog).getByLabelText('Into namespace'), { target: { value: 'shop' } });
    expect(within(dialog).getByRole('alert').textContent).toMatch(/only brings back what was deleted/);
    fireEvent.change(within(dialog).getByLabelText('Into namespace'), { target: { value: 'shop-copy' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toBe('/apis/velero.io/v1/namespaces/openshift-adp/restores?dryRun=All');
    expect(writes()[1].body).toMatchObject({ kind: 'Restore', spec: { backupName: 'shop-done', restorePVs: true, namespaceMapping: { shop: 'shop-copy' } } });
  });

  it('a failed read is an error, not "no backups"', async () => {
    backupsForbidden = true;
    renderWithProviders(<BackupsView />);
    expect(await screen.findByText('Backups could not be read')).toBeTruthy();
    expect(screen.queryByText('No backups yet.')).toBeNull();
  });
});
