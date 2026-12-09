// @vitest-environment jsdom
/**
 * New project: the project first, then a dry run of everything else, then
 * the creates in order; a failed check leaves only the project and offers a
 * uid-guarded delete; a refused project tries nothing else.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../components/workloads/__tests__/actionHarness';

let projectApi = true;
vi.mock('../../hooks/useDiscovery', () => ({
  useDiscovery: () => ({
    resourceRegistry: new Map(projectApi ? [['project.openshift.io/projectrequests', { group: 'project.openshift.io', plural: 'projectrequests' }]] : [['apps/deployments', { group: 'apps', plural: 'deployments' }]]),
    isLoading: false, error: null,
  }),
}));
const navigate = vi.fn();
vi.mock('../../hooks/useNavigateTab', () => ({ useNavigateTab: () => navigate }));

const { default: NewProjectView } = await import('../NewProjectView');

let projectStatus = 201;
let quotaDryRunFails = false;

beforeEach(() => {
  installFetch();
  projectApi = true;
  projectStatus = 201;
  quotaDryRunFails = false;
  navigate.mockReset();
  setAllow({ 'create/projectrequests': true, 'create/namespaces': true });
  respond((c) => {
    if (c.method === 'POST' && (c.path === '/apis/project.openshift.io/v1/projectrequests' || c.path === '/api/v1/namespaces')) {
      return projectStatus === 201
        ? json({ kind: 'Project', metadata: { name: 'payments', uid: 'uid-proj' } }, 201)
        : json({ kind: 'Status', status: 'Failure', reason: 'AlreadyExists', code: 409, message: 'project.project.openshift.io "payments" already exists' }, 409);
    }
    if (c.method === 'POST' && c.path.startsWith('/api/v1/namespaces/payments/resourcequotas?dryRun=All') && quotaDryRunFails) {
      return json({ kind: 'Status', status: 'Failure', reason: 'Forbidden', code: 403, message: 'resourcequotas is forbidden' }, 403);
    }
    if (c.method === 'POST') return json({ ...c.body, metadata: { ...c.body.metadata, uid: `uid-${c.body.kind}` } }, 201);
    if (c.method === 'DELETE') return json({ kind: 'Status', status: 'Success' });
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function fill() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'payments' } });
  fireEvent.change(screen.getByLabelText('CPU requests'), { target: { value: '8' } });
  fireEvent.click(screen.getByRole('button', { name: /Add access/ }));
  fireEvent.change(screen.getByLabelText('Access 1 name'), { target: { value: 'payments-devs' } });
}

const createBtn = () => screen.getByRole('button', { name: /Create project/ }) as HTMLButtonElement;

describe('New project', () => {
  it('creates the project, dry-runs the rest, then creates it in order', async () => {
    renderWithProviders(<NewProjectView />);
    fill();
    expect(screen.getByText('Quota: requests.cpu 8')).toBeTruthy();
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    fireEvent.click(createBtn());
    fireEvent.click(await screen.findByRole('button', { name: 'Open project payments' }));
    expect(navigate).toHaveBeenCalledWith('/project/payments', 'payments');
    const order = writes().map((w) => `${w.method} ${w.path}`);
    expect(order[0]).toBe('POST /apis/project.openshift.io/v1/projectrequests');
    const dry = order.filter((o) => o.includes('dryRun=All'));
    expect(dry).toHaveLength(6);
    expect(order.slice(1 + 6)).toEqual([
      'POST /api/v1/namespaces/payments/resourcequotas',
      'POST /apis/networking.k8s.io/v1/namespaces/payments/networkpolicies',
      'POST /apis/networking.k8s.io/v1/namespaces/payments/networkpolicies',
      'POST /apis/networking.k8s.io/v1/namespaces/payments/networkpolicies',
      'POST /apis/networking.k8s.io/v1/namespaces/payments/networkpolicies',
      'POST /apis/rbac.authorization.k8s.io/v1/namespaces/payments/rolebindings',
    ]);
    expect(writes().at(-2)!.body.metadata.name).toBe('default-deny-ingress');
  });

  it('a failed check creates nothing else and offers to delete exactly that project', async () => {
    quotaDryRunFails = true;
    renderWithProviders(<NewProjectView />);
    fill();
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    fireEvent.click(createBtn());
    expect((await screen.findByRole('alert')).textContent).toMatch(/The project exists, but 1 of the other objects would fail, so none of them were created/);
    expect(screen.getByText(/resourcequotas is forbidden/)).toBeTruthy();
    expect(writes().filter((w) => w.method === 'POST' && !w.path.includes('dryRun'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete project payments' }));
    await waitFor(() => expect(writes().some((w) => w.method === 'DELETE')).toBe(true));
    expect(writes().find((w) => w.method === 'DELETE')).toMatchObject({ path: '/api/v1/namespaces/payments', body: { preconditions: { uid: 'uid-proj' } } });
    expect(await screen.findByText('Project payments is being deleted, with everything in it.')).toBeTruthy();
  });

  it('when the project cannot be created nothing else is tried', async () => {
    projectStatus = 409;
    renderWithProviders(<NewProjectView />);
    fill();
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    fireEvent.click(createBtn());
    expect((await screen.findByRole('alert')).textContent).toMatch(/not created, so nothing else was tried/);
    expect(screen.getByText(/already exists/)).toBeTruthy();
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Delete project/ })).toBeNull();
  });

  it('without the project API it creates a labelled Namespace', async () => {
    projectApi = false;
    renderWithProviders(<NewProjectView />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'payments' } });
    fireEvent.click(screen.getByLabelText(/Isolate network traffic/));
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    fireEvent.click(createBtn());
    await screen.findByRole('button', { name: 'Open project payments' });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ path: '/api/v1/namespaces', body: { kind: 'Namespace', metadata: { name: 'payments', labels: { 'app.kubernetes.io/managed-by': 'openshiftpulse' } } } });
  });

  it('without permission Create is disabled and says why', async () => {
    setAllow({ 'create/projectrequests': false });
    renderWithProviders(<NewProjectView />);
    fill();
    await waitFor(() => expect(createBtn().title).toMatch(/permission to create projects/));
    expect(createBtn().disabled).toBe(true);
  });

  it('a reserved or invalid name shows why and plans nothing', () => {
    renderWithProviders(<NewProjectView />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'openshift-mine' } });
    expect(screen.getByText(/reserved/)).toBeTruthy();
    expect(screen.getByText('Fix the fields above to see the plan.')).toBeTruthy();
    expect(createBtn().disabled).toBe(true);
  });
});
