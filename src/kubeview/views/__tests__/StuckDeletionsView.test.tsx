// @vitest-environment jsdom
/**
 * Stuck deleting page: rows with the reason and Ask Pulse carrying the
 * object; a kind that cannot be read is reported, so an empty table is
 * only "nothing stuck" when every kind was read.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, cleanup, within } from '@testing-library/react';
import { installFetch, respond, json, renderWithProviders } from '../../components/workloads/__tests__/actionHarness';

const askPulse = vi.fn();
vi.mock('../../engine/askPulse', () => ({ askPulse: (...a: unknown[]) => askPulse(...a) }));
const navigate = vi.fn();
vi.mock('../../hooks/useNavigateTab', () => ({ useNavigateTab: () => navigate }));

const { default: StuckDeletionsView } = await import('../StuckDeletionsView');

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
let podsForbidden = false;
let stuck = true;

beforeEach(() => {
  installFetch();
  askPulse.mockReset();
  navigate.mockReset();
  podsForbidden = false;
  stuck = true;
  respond((c) => {
    if (c.method !== 'GET') return undefined;
    const list = (items: unknown[]) => json({ kind: 'List', apiVersion: 'v1', items });
    if (c.path === '/api/v1/pods') {
      if (podsForbidden) return json({ kind: 'Status', status: 'Failure', reason: 'Forbidden', code: 403, message: 'pods is forbidden' }, 403);
      return list([{ metadata: { name: 'pg-0', namespace: 'db' }, spec: { volumes: [{ persistentVolumeClaim: { claimName: 'data-pg-0' } }] } }]);
    }
    if (c.path === '/api/v1/persistentvolumeclaims') {
      return list(stuck ? [{ metadata: { name: 'data-pg-0', namespace: 'db', deletionTimestamp: ago(42), finalizers: ['kubernetes.io/pvc-protection'] } }] : []);
    }
    if (c.path === '/api/v1/namespaces') {
      return list(stuck ? [{ metadata: { name: 'team-x', deletionTimestamp: ago(180) }, spec: { finalizers: ['kubernetes'] }, status: { conditions: [{ type: 'NamespaceContentRemaining', status: 'True', message: 'widgets.acme.io has 2 resource instances' }] } }] : []);
    }
    return list([]);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Stuck deleting page', () => {
  it('lists stuck objects oldest first with what holds each one', async () => {
    renderWithProviders(<StuckDeletionsView />);
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0].textContent).toMatch(/team-x.*Namespace.*3h 0m.*NamespaceContentRemaining: widgets\.acme\.io has 2 resource instances/);
    expect(rows[1].textContent).toMatch(/db\/data-pg-0.*42 min.*kubernetes\.io\/pvc-protection.*Still mounted by pod pg-0/);
  });

  it('Ask Pulse hands the object to chat', async () => {
    renderWithProviders(<StuckDeletionsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask Pulse about data-pg-0' }));
    expect(askPulse).toHaveBeenCalledWith(
      expect.stringMatching(/PersistentVolumeClaim db\/data-pg-0 has been deleting for 42 min\. Why is it stuck/),
      { kind: 'PersistentVolumeClaim', name: 'data-pg-0', namespace: 'db', gvr: 'v1~persistentvolumeclaims' },
    );
  });

  it('opens a cluster-scoped object with _ as the namespace', async () => {
    renderWithProviders(<StuckDeletionsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'team-x' }));
    expect(navigate).toHaveBeenCalledWith('/r/v1~namespaces/_/team-x', 'team-x');
  });

  it('a kind that cannot be read is reported, and "nothing stuck" is qualified', async () => {
    podsForbidden = true;
    stuck = false;
    renderWithProviders(<StuckDeletionsView />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not check Pods:/);
    expect(screen.getByText('Nothing stuck among the kinds that could be read.')).toBeTruthy();
    expect(screen.queryByText('Nothing is stuck deleting.')).toBeNull();
  });

  it('says plainly when nothing is stuck and every kind was read', async () => {
    stuck = false;
    renderWithProviders(<StuckDeletionsView />);
    expect(await screen.findByText('Nothing is stuck deleting.')).toBeTruthy();
    expect(screen.getByText(/Checked 11 of 11 kinds/)).toBeTruthy();
  });
});
