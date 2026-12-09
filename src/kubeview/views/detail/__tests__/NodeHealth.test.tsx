// @vitest-environment jsdom
/**
 * Sick-node page: headline and facts, disk breakdown, top pods with Evict
 * (dry run, then the Eviction API, PDB named), condition history, node log
 * through the journal filter with fallback, and failures shown as failures.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';
import type { K8sResource } from '../../../engine/renderers';

const GB = 1e9;
let metricsLocal = true;
vi.mock('../../../components/metrics/prometheus', async (orig) => ({
  ...(await orig<object>()),
  metricsAvailableFor: () => metricsLocal,
  queryRange: async () => [{ metric: { condition: 'DiskPressure' }, values: [[1, '1']] }, { metric: { condition: 'Ready' }, values: [[1, '1']] }],
}));

const { KindSections } = await import('../KindSections');

const node = {
  apiVersion: 'v1', kind: 'Node',
  metadata: {
    name: 'worker-3', uid: 'n1',
    labels: { 'node-role.kubernetes.io/worker': '', 'node.kubernetes.io/instance-type': 'm6i.2xlarge', 'topology.kubernetes.io/zone': 'us-east-1b' },
    annotations: { 'machineconfiguration.openshift.io/currentConfig': 'rendered-worker-1', 'machineconfiguration.openshift.io/desiredConfig': 'rendered-worker-1', 'machineconfiguration.openshift.io/state': 'Done' },
  },
  status: {
    conditions: [
      { type: 'Ready', status: 'True' },
      { type: 'DiskPressure', status: 'True', lastTransitionTime: new Date(Date.now() - 600_000).toISOString(), message: 'ephemeral-storage available 11 GB < 15%' },
    ],
    allocatable: { memory: '30Gi', cpu: '7500m', pods: '250' },
    nodeInfo: { osImage: 'Red Hat Enterprise Linux CoreOS 418.94', kubeletVersion: 'v1.31.6' },
  },
} as unknown as K8sResource;

const summary = {
  node: { fs: { usedBytes: 109 * GB, capacityBytes: 120 * GB }, runtime: { imageFs: { usedBytes: 61 * GB, capacityBytes: 120 * GB } }, memory: { workingSetBytes: 10 * 1024 ** 3 }, cpu: { usageNanoCores: 3e9 } },
  pods: [{
    podRef: { name: 'report-builder-q2x9k', namespace: 'shop' },
    cpu: { usageNanoCores: 310e6 }, memory: { workingSetBytes: 1.2 * GB },
    containers: [{ name: 'main', rootfs: { usedBytes: 1 * GB }, logs: { usedBytes: 0.4 * GB } }],
    volume: [{ name: 'scratch', usedBytes: 22 * GB }],
    'ephemeral-storage': { usedBytes: 23.4 * GB },
  }],
};
const pod = {
  metadata: { name: 'report-builder-q2x9k', namespace: 'shop', uid: 'p1', labels: { app: 'report' }, ownerReferences: [{ kind: 'ReplicaSet', name: 'report-builder-6d8f9', controller: true }] },
  spec: { nodeName: 'worker-3', volumes: [{ name: 'scratch', emptyDir: {} }], containers: [{ name: 'main' }] },
};

let summaryStatus = 200;
let summaryBody: unknown = null;
let journalFiltered = true;
let evictStatus = 201;
let logStatus = 200;
beforeEach(() => {
  installFetch();
  metricsLocal = true;
  summaryStatus = 200;
  summaryBody = null;
  journalFiltered = true;
  evictStatus = 201;
  logStatus = 200;
  setAllow({ 'create/pods/eviction': true });
  respond((c) => {
    if (c.url.includes('/api/v1/nodes/worker-3/proxy/stats/summary')) return summaryStatus === 200 ? json(summaryBody ?? summary) : json({ kind: 'Status', code: summaryStatus, message: 'forbidden' }, summaryStatus);
    if (c.path.startsWith('/api/v1/pods?fieldSelector=')) return json({ kind: 'PodList', apiVersion: 'v1', items: [pod] });
    if (c.path.startsWith('/api/v1/events?fieldSelector=reason')) {
      return json({ kind: 'EventList', apiVersion: 'v1', items: [
        { metadata: { name: 'e1' }, reason: 'Evicted', source: { host: 'worker-3' }, lastTimestamp: new Date().toISOString() },
        { metadata: { name: 'e2' }, reason: 'Evicted', source: { host: 'worker-1' }, lastTimestamp: new Date().toISOString() },
      ] });
    }
    if (c.path.startsWith('/api/v1/events?fieldSelector=involvedObject')) {
      return json({ kind: 'EventList', apiVersion: 'v1', items: [{ metadata: { name: 'e3', uid: 'e3' }, type: 'Warning', reason: 'FreeDiskSpaceFailed', message: 'only 3 GB eligible', lastTimestamp: new Date().toISOString() }] });
    }
    if (c.path === '/apis/policy/v1/namespaces/shop/poddisruptionbudgets') {
      return json({ kind: 'PodDisruptionBudgetList', apiVersion: 'policy/v1', items: [{ metadata: { name: 'report-pdb' }, spec: { selector: { matchLabels: { app: 'report' } } } }] });
    }
    if (c.method === 'POST' && c.path.endsWith('/eviction')) {
      return evictStatus === 429 ? json({ kind: 'Status', code: 429, message: 'Cannot evict pod as it would violate the pod\'s disruption budget.' }, 429) : json({ kind: 'Status', status: 'Success' }, 201);
    }
    if (logStatus !== 200 && c.url.includes('/proxy/logs/')) return json({ kind: 'Status', code: logStatus, message: 'forbidden' }, logStatus);
    if (c.url.includes('/api/v1/nodes/worker-3/proxy/logs/journal?unit=')) {
      return journalFiltered
        ? new Response('Dec 05 14:01:13 worker-3 kubenswrapper: failed to garbage collect required amount of images\n', { status: 200 })
        : new Response('<pre>\n<a href="x.journal">x.journal</a>\n</pre>', { status: 200 });
    }
    if (c.url.includes('/api/v1/nodes/worker-3/proxy/logs/?query=')) return new Response('Dec 05 14:02:40 eviction_manager: attempting to reclaim ephemeral-storage\n', { status: 200 });
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Node health', () => {
  it('says what is wrong, what the node is, and the four numbers', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText(/^DiskPressure since/)).toBeTruthy();
    expect(screen.getByText(/m6i.2xlarge · us-east-1b/)).toBeTruthy();
    expect(screen.getByText(/MachineConfig up to date/)).toBeTruthy();
    expect(await screen.findByText(/91%$/)).toBeTruthy(); // 109/120 GB
    expect(await screen.findByText('1 pod')).toBeTruthy(); // only worker-3's eviction
    expect(screen.getByText('1 / 250')).toBeTruthy();
  });

  it('a failed stats read is shown as failed, not as an empty disk', async () => {
    summaryStatus = 403;
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText('The kubelet stats summary could not be read')).toBeTruthy();
    expect(screen.queryByText('What fills the disk')).toBeNull();
  });
});

describe('What fills the disk', () => {
  it('breaks root disk down and points the rest at Debug shell', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    const section = (await screen.findByText('What fills the disk')).closest('section') ?? document.body;
    expect(within(section as HTMLElement).getByText('emptyDir')).toBeTruthy();
    expect(within(section as HTMLElement).getByText(/shop\/report-builder-q2x9k 20.5 Gi/)).toBeTruthy();
    expect(within(section as HTMLElement).getByText(/run du/)).toBeTruthy();
  });
});

describe('Evict from top pods', () => {
  it('names the controller, data and PDB, then dry-runs before evicting', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText('none set')).toBeTruthy();
    const btn = screen.getByRole('button', { name: /Evict…/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/ReplicaSet report-builder-6d8f9 recreates it/)).toBeTruthy();
    expect(within(dialog).getByText(/20.5 Gi in emptyDir volumes is deleted/)).toBeTruthy();
    expect(within(dialog).getByText('report-pdb')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Evict pod' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0]).toMatchObject({ method: 'POST', path: '/api/v1/namespaces/shop/pods/report-builder-q2x9k/eviction?dryRun=All' });
    expect(writes()[1]).toMatchObject({ method: 'POST', path: '/api/v1/namespaces/shop/pods/report-builder-q2x9k/eviction', body: { kind: 'Eviction' } });
  });
});

describe('Conditions and node log', () => {
  it('shows the condition rows, the condition message and node events', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByLabelText('DiskPressure over the last 6 hours')).toBeTruthy();
    expect(screen.getByText(/ephemeral-storage available 11 GB < 15%/)).toBeTruthy();
    expect(await screen.findByText(/FreeDiskSpaceFailed — only 3 GB eligible/)).toBeTruthy();
  });

  it('reads the kubelet journal through the OpenShift filter', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText(/failed to garbage collect/)).toBeTruthy();
    expect(screen.getByText(/journal unit kubelet.service/)).toBeTruthy();
  });

  it('falls back to the node log query when the journal path returns a listing', async () => {
    journalFiltered = false;
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText(/attempting to reclaim/)).toBeTruthy();
    expect(screen.getByText(/node log query "kubelet"/)).toBeTruthy();
  });
});

describe('Node page failure and quiet paths', () => {
  it('a PDB refusal says nothing was evicted, after a dry run that passed', async () => {
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    const btn = await screen.findByRole('button', { name: /Evict…/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    evictStatus = 429;
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Evict pod' }));
    expect(await within(dialog).findByText(/report-pdb.*does not allow this eviction right now, so nothing was evicted/)).toBeTruthy();
  });

  it('forbidden node logs say which permission is missing', async () => {
    logStatus = 403;
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText(/permission to read node logs \(nodes\/proxy\)/)).toBeTruthy();
  });

  it('a remote cluster without metrics says so instead of an empty history', async () => {
    metricsLocal = false;
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText(/Condition history/)).toBeTruthy();
    expect(screen.queryByLabelText('DiskPressure over the last 6 hours')).toBeNull();
  });

  it('a healthy node reads Ready', async () => {
    const healthy = { ...node, status: { ...(node as unknown as { status: object }).status, conditions: [{ type: 'Ready', status: 'True' }] } } as unknown as K8sResource;
    renderWithProviders(<KindSections resource={healthy} go={vi.fn()} />);
    expect(await screen.findByText('Ready')).toBeTruthy();
  });
});

describe('Node page with a malformed stats summary', () => {
  it('an answer without node statistics is a failed read, not a crash or an empty disk', async () => {
    summaryBody = { kind: 'List', apiVersion: 'v1', items: [] };
    renderWithProviders(<KindSections resource={node} go={vi.fn()} />);
    expect(await screen.findByText('The kubelet stats summary could not be read')).toBeTruthy();
    expect(screen.queryByText('What fills the disk')).toBeNull();
  });
});
