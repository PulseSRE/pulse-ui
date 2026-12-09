// @vitest-environment jsdom
/**
 * Tests that every inbox item status renders at least one action button
 * in the detail drawer. Catches dead-end states.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The drawer links and navigates through the router.
const render = (ui: Parameters<typeof rtlRender>[0]) => rtlRender(ui, { wrapper: MemoryRouter });
import { TaskDetailDrawer } from '../TaskDetailDrawer';
import type { InboxItem } from '../../../engine/inboxApi';
import { useFleetStore } from '../../../store/fleetStore';

vi.mock('../../../store/inboxStore', () => ({
  useInboxStore: vi.fn((selector) => {
    const state = {
      resolve: vi.fn(),
      claim: vi.fn(),
      dismiss: vi.fn(),
      restore: vi.fn(),
      advanceStatus: vi.fn(),
      refresh: vi.fn(),
      setSelectedItem: vi.fn(),
    };
    return selector(state);
  }),
}));

vi.mock('../../../store/agentStore', () => ({
  useAgentStore: { getState: () => ({ connectAndSend: vi.fn() }) },
}));

vi.mock('../../../store/uiStore', () => ({
  useUIStore: { getState: () => ({ expandAISidebar: vi.fn(), setAISidebarMode: vi.fn(), addToast: vi.fn(), setActiveTab: vi.fn() }) },
}));

vi.mock('../../../engine/inboxApi', async () => {
  const actual = await vi.importActual('../../../engine/inboxApi');
  return {
    ...actual,
    fetchInboxInvestigation: vi.fn().mockRejectedValue(new Error('not found')),
  };
});

function makeItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 'inb-test',
    item_type: 'finding',
    status: 'new',
    title: 'Test item',
    summary: 'Test summary',
    severity: 'warning',
    priority_score: 2.0,
    confidence: 0.8,
    noise_score: 0,
    namespace: 'default',
    resources: [{ kind: 'Pod', name: 'test-pod', namespace: 'default' }],
    correlation_key: null,
    claimed_by: null,
    claimed_at: null,
    created_by: 'system:monitor',
    due_date: null,
    finding_id: null,
    view_id: null,
    pinned_by: [],
    metadata: {},
    created_at: Date.now() / 1000,
    updated_at: Date.now() / 1000,
    resolved_at: null,
    snoozed_until: null,
    ...overrides,
  };
}

const ALL_STATUSES: Array<{ status: string; item_type: string; metadata?: Record<string, unknown> }> = [
  { status: 'new', item_type: 'finding' },
  { status: 'agent_reviewing', item_type: 'finding' },
  { status: 'agent_cleared', item_type: 'finding', metadata: { dismiss_reason: 'No issue found' } },
  { status: 'agent_review_failed', item_type: 'finding', metadata: { agent_error: 'Timeout' } },
  { status: 'triaged', item_type: 'finding', metadata: { triaged: true } },
  { status: 'claimed', item_type: 'task' },
  { status: 'in_progress', item_type: 'task' },
  { status: 'in_progress', item_type: 'finding' },
  { status: 'resolved', item_type: 'finding' },
  { status: 'new', item_type: 'task' },
  { status: 'triaged', item_type: 'assessment' },
  { status: 'triaged', item_type: 'alert' },
];

describe('TaskDetailDrawer — no dead-end states', () => {
  ALL_STATUSES.forEach(({ status, item_type, metadata }) => {
    it(`${item_type}/${status} renders at least one action button`, () => {
      const item = makeItem({
        status: status as InboxItem['status'],
        item_type: item_type as InboxItem['item_type'],
        metadata: metadata || {},
      });
      render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);

      const buttons = screen.getAllByRole('button');
      const actionButtons = buttons.filter(
        (b) => b.textContent !== '×' && !b.textContent?.includes('Close'),
      );
      expect(
        actionButtons.length,
        `${item_type}/${status} has no action buttons — dead end!`,
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it('agent_reviewing shows spinner message', () => {
    const item = makeItem({ status: 'agent_reviewing' });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/investigating/i).length).toBeGreaterThanOrEqual(1);
  });

  it('agent_cleared shows dismiss reason and Restore button', () => {
    const item = makeItem({
      status: 'agent_cleared',
      metadata: { dismiss_reason: 'Expected behavior on ROSA clusters' },
    });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Expected behavior/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Restore to Inbox/i).length).toBeGreaterThanOrEqual(1);
  });

  it('triaged shows Claim button', () => {
    const item = makeItem({ status: 'triaged' });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Claim/i).length).toBeGreaterThanOrEqual(1);
  });

  it('claimed shows Ask Pulse to investigate', () => {
    const item = makeItem({ status: 'claimed', claimed_by: 'user' });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Ask Pulse to investigate/i).length).toBeGreaterThanOrEqual(1);
  });

  it('Inbox items are agent data, so Ask Pulse to investigate and Execute stay usable on a remote cluster', () => {
    useFleetStore.setState({ activeClusterId: 'prod-east' } as never);
    try {
      const item = makeItem({ status: 'claimed', claimed_by: 'user', metadata: { action_plan: [{ title: 'Restart', description: 'restart it', tool: 'restart_deployment', tool_input: { name: 'web' }, risk: 'low', status: 'pending' }] } });
      render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
      for (const b of screen.getAllByRole('button', { name: 'Ask Pulse to investigate' })) expect((b as HTMLButtonElement).disabled).toBe(false);
      const exec = screen.getAllByRole('button', { name: /Execute/ });
      expect(exec.length).toBeGreaterThan(0);
      for (const b of exec) expect((b as HTMLButtonElement).disabled).toBe(false);
    } finally {
      useFleetStore.setState({ activeClusterId: 'local' } as never);
    }
  });

  it('a failed chat step keeps a retry cue beside Ask Pulse', () => {
    const item = makeItem({ status: 'in_progress', metadata: { action_plan: [{ title: 'Check logs', description: 'look', tool: null, tool_input: null, risk: 'low', status: 'failed' }] } });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Ask Pulse' })).toBeTruthy();
    expect(screen.getByTestId('step-retry-cue').textContent).toMatch(/retry/);
  });

  it('in_progress shows Resolve button', () => {
    const item = makeItem({ status: 'in_progress' });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Resolve/i).length).toBeGreaterThanOrEqual(1);
  });

  it('agent_review_failed shows retry/manual/dismiss buttons', () => {
    const item = makeItem({
      status: 'agent_review_failed',
      metadata: { agent_error: 'Timeout during analysis' },
    });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Retry Agent Analysis/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Ask Pulse to investigate/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Dismiss/i).length).toBeGreaterThanOrEqual(1);
  });

  it('action plan renders numbered steps with execute/skip buttons', () => {
    const item = makeItem({
      status: 'triaged',
      metadata: {
        action_plan: [
          {
            title: 'Scale down replicas',
            description: 'Reduce to 1 replica',
            tool: 'scale_deployment',
            tool_input: { name: 'web', namespace: 'prod', replicas: 1 },
            risk: 'medium',
            status: 'pending',
          },
          {
            title: 'Check pod logs',
            description: 'Review recent logs',
            tool: null,
            tool_input: null,
            risk: 'low',
            status: 'complete',
          },
        ],
      },
    });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/Action Plan/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Scale down replicas/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/1\/2 steps complete/i).length).toBeGreaterThanOrEqual(1);
  });
});

describe('TaskDetailDrawer — durable approvals', () => {
  afterEach(cleanup);

  it('lets the person answer a waiting durable run from its inbox item', () => {
    const item = makeItem({
      item_type: 'task',
      metadata: { generator: 'durable_approvals', workflow_id: 'plan-crashloop-abc', phase_id: 'remediate' },
    });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.getAllByText(/A durable run is waiting for your approval/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Approve').length).toBeGreaterThanOrEqual(1);
  });

  it('shows nothing to answer once the item is resolved', () => {
    const item = makeItem({
      item_type: 'task',
      status: 'resolved',
      metadata: { generator: 'durable_approvals', workflow_id: 'plan-crashloop-abc', phase_id: 'remediate' },
    });
    render(<TaskDetailDrawer item={item} onClose={vi.fn()} />);
    expect(screen.queryByText(/A durable run is waiting for your approval/)).toBeNull();
  });
});


describe('TaskDetailDrawer — links for cluster update items', () => {
  afterEach(cleanup);
  const openLink = (name: string) => screen.queryByRole('link', { name });

  it('renders "Open Updates" from metadata.ui_link', () => {
    render(<TaskDetailDrawer item={makeItem({ resources: [{ kind: 'ClusterVersion', name: 'version' }], metadata: { ui_link: '/admin?tab=updates', generator: 'upgrade_available' } })} onClose={vi.fn()} />);
    expect(openLink('Open Updates')?.getAttribute('href')).toBe('/admin?tab=updates');
  });

  it.each(['upgrade_available', 'upgrade_api_removals'])('falls back to the %s generator for items made before ui_link existed', (generator) => {
    render(<TaskDetailDrawer item={makeItem({ metadata: { generator } })} onClose={vi.fn()} />);
    expect(openLink('Open Updates')?.getAttribute('href')).toBe('/admin?tab=updates');
  });

  it.each(['https://evil.example/admin', '//evil.example/admin', '/\\evil.example', 'javascript:alert(1)'])('ignores a ui_link that is not a same-app path (%s)', (ui_link) => {
    render(<TaskDetailDrawer item={makeItem({ metadata: { ui_link } })} onClose={vi.fn()} />);
    expect(openLink('Open Updates')).toBeNull();
    expect(openLink('Open in Pulse')).toBeNull();
    expect(document.querySelector('a[href*="evil"], a[href^="javascript"]')).toBeNull();
  });

  it.each(['/%2F%2Fevil.example', '/%5Cevil.example', '/%2f%2fevil.example'])('an encoded path (%s) stays an in-app link', (ui_link) => {
    render(<TaskDetailDrawer item={makeItem({ metadata: { ui_link } })} onClose={vi.fn()} />);
    const href = openLink('Open in Pulse')?.getAttribute('href') ?? '';
    expect(href.startsWith('/')).toBe(true);
    expect(href.startsWith('//')).toBe(false);
    expect(href.startsWith('/\\')).toBe(false);
    expect(new URL(href, 'https://pulse.example').host).toBe('pulse.example');
  });

  it('an unsafe ui_link on an update item still falls back to the Updates tab, not the link', () => {
    render(<TaskDetailDrawer item={makeItem({ metadata: { ui_link: '//evil.example', generator: 'upgrade_api_removals' } })} onClose={vi.fn()} />);
    expect(openLink('Open Updates')?.getAttribute('href')).toBe('/admin?tab=updates');
  });

  it('an operator approval item opens Operators › Needs approval, also without ui_link', () => {
    render(<TaskDetailDrawer item={makeItem({ resources: [{ kind: 'InstallPlan', name: 'install-new', namespace: 'openshift-operators' }], metadata: { ui_link: '/operators?view=approvals', generator: 'operator_approvals' } })} onClose={vi.fn()} />);
    expect(openLink('Open Needs approval')?.getAttribute('href')).toBe('/operators?view=approvals');
    cleanup();
    render(<TaskDetailDrawer item={makeItem({ metadata: { generator: 'operator_approvals' } })} onClose={vi.fn()} />);
    expect(openLink('Open Needs approval')?.getAttribute('href')).toBe('/operators?view=approvals');
  });

  it('the ClusterVersion resource links to Admin › Updates, not a generic resource page', () => {
    render(<TaskDetailDrawer item={makeItem({ resources: [{ kind: 'ClusterVersion', name: 'version' }] })} onClose={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'ClusterVersion/version' }).getAttribute('href')).toBe('/admin?tab=updates');
  });

  it('other resources keep their resource page', () => {
    render(<TaskDetailDrawer item={makeItem()} onClose={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Pod/test-pod' }).getAttribute('href')).toContain('/r/v1~pods/default/test-pod');
    expect(openLink('Open Updates')).toBeNull();
  });
});

describe('TaskDetailDrawer — incident page link', () => {
  it('links to the item\'s incident page', () => {
    render(<TaskDetailDrawer item={makeItem({ id: 'inb 7' })} onClose={vi.fn()} />);
    const link = screen.getByRole('link', { name: /Work it as an incident/ });
    expect(link.getAttribute('href')).toBe('/inbox/inb%207');
  });
});
