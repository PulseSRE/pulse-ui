// @vitest-environment jsdom
/** Sync history: Roll back to a past revision (pausing auto-sync) and Resume auto-sync. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { installFetch, setAllow, writes, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';
import { SyncHistoryTab } from '../SyncHistoryTab';
import { PAUSED_ANNOTATION } from '../../../engine/argoRollback';
import type { ArgoApplication } from '../../../engine/types';

const app = (o: Record<string, unknown> = {}) => ({
  apiVersion: 'argoproj.io/v1alpha1', kind: 'Application',
  metadata: { name: 'shop', namespace: 'openshift-gitops', resourceVersion: '77' },
  spec: { project: 'default', destination: {}, source: { repoURL: 'https://github.com/acme/deploy', path: 'apps/shop' }, syncPolicy: { automated: { prune: true } } },
  status: {
    sync: { status: 'Synced' }, health: { status: 'Healthy' },
    history: [
      { id: 3, revision: 'ccc1111', deployedAt: new Date(Date.now() - 3600e3).toISOString() },
      { id: 2, revision: 'bbb2222', deployedAt: new Date(Date.now() - 86400e3).toISOString(), source: { repoURL: 'https://github.com/acme/deploy', path: 'apps/shop' } },
    ],
  },
  ...o,
}) as unknown as ArgoApplication;

beforeEach(() => { installFetch(); setAllow({ 'patch/applications': true }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Sync history rollback', () => {
  it('marks the deployed revision and rolls back to an older one, pausing auto-sync', async () => {
    renderWithProviders(<SyncHistoryTab applications={[app()]} go={vi.fn()} />);
    expect(screen.getByText('deployed now')).toBeTruthy();
    const btn = screen.getByRole('button', { name: /Roll back to this/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toMatch(/Auto-sync is on and would put Git HEAD straight back, so it is turned off/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      method: 'PATCH', path: '/apis/argoproj.io/v1alpha1/namespaces/openshift-gitops/applications/shop', contentType: 'application/merge-patch+json',
      body: { metadata: { resourceVersion: '77' }, spec: { syncPolicy: { automated: null } }, operation: { sync: { revision: 'bbb2222' } } },
    });
  });

  it('is disabled with the reason while an operation runs, or without permission', async () => {
    renderWithProviders(<SyncHistoryTab applications={[app({ operation: { sync: { revision: 'x' } } })]} go={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /Roll back to this/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/operation is running/);
    cleanup();
    setAllow({ 'patch/applications': false });
    renderWithProviders(<SyncHistoryTab applications={[app()]} go={vi.fn()} />);
    const b2 = screen.getByRole('button', { name: /Roll back to this/ }) as HTMLButtonElement;
    await waitFor(() => expect(b2.title).toMatch(/permission to change Applications in openshift-gitops/));
  });

  it('lists applications Pulse paused and resumes their exact settings', async () => {
    const paused = app({
      metadata: { name: 'shop', namespace: 'openshift-gitops', resourceVersion: '80', annotations: { [PAUSED_ANNOTATION]: '{"prune":true}' } },
      spec: { project: 'default', destination: {}, source: { repoURL: 'r' }, syncPolicy: {} },
    });
    renderWithProviders(<SyncHistoryTab applications={[paused]} go={vi.fn()} />);
    expect(screen.getByText(/Auto-sync paused by a Pulse rollback/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Resume auto-sync/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resume auto-sync' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ metadata: { resourceVersion: '80', annotations: { [PAUSED_ANNOTATION]: null } }, spec: { syncPolicy: { automated: { prune: true } } } });
  });
});
