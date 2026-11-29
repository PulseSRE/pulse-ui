// @vitest-environment jsdom
/**
 * Findings that carry their fix as steps (`metadata.checklist`, pulse-agent's
 * cloud_credentials scanner) show those steps in order in the drawer. They
 * reached the UI only as one summary paragraph.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TaskDetailDrawer, FixChecklist } from '../TaskDetailDrawer';
import type { InboxItem } from '../../../engine/inboxApi';

const render = (ui: Parameters<typeof rtlRender>[0]) => rtlRender(ui, { wrapper: MemoryRouter });

vi.mock('../../../store/inboxStore', () => ({
  useInboxStore: vi.fn((selector) =>
    selector({ resolve: vi.fn(), claim: vi.fn(), dismiss: vi.fn(), restore: vi.fn(), advanceStatus: vi.fn(), refresh: vi.fn(), setSelectedItem: vi.fn() }),
  ),
}));
vi.mock('../../../store/agentStore', () => ({ useAgentStore: { getState: () => ({ connectAndSend: vi.fn() }) } }));
vi.mock('../../../store/uiStore', () => ({
  useUIStore: { getState: () => ({ expandAISidebar: vi.fn(), setAISidebarMode: vi.fn(), addToast: vi.fn(), setActiveTab: vi.fn() }) },
}));

afterEach(cleanup);

const STEPS = [
  'Grant the root credential ec2:DescribeInstances and iam:PassRole.',
  'Wait for cloud-credential to sync the target Secret openshift-machine-api/aws-cloud-credentials.',
  'Check the CredentialsRequest condition clears.',
];

function itemWith(metadata: Record<string, unknown>): InboxItem {
  return {
    id: 'inb-1', item_type: 'finding', status: 'new', title: 'cloud-credential Degraded: machine-api', summary: 's',
    severity: 'critical', priority_score: 2, confidence: 0.9, noise_score: 0, namespace: 'openshift-cloud-credential-operator',
    resources: [], correlation_key: null, claimed_by: null, claimed_at: null, created_by: 'system:monitor', due_date: null,
    finding_id: 'f-1', view_id: null, pinned_by: [], metadata, created_at: 0, updated_at: 0, resolved_at: null, snoozed_until: null,
  } as unknown as InboxItem;
}

describe('fix checklist', () => {
  it('lists the steps in order', () => {
    render(<TaskDetailDrawer item={itemWith({ checklist: STEPS })} onClose={() => {}} />);
    const list = screen.getByTestId('fix-checklist');
    expect(within(list).getByText('How to fix it')).toBeDefined();
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(STEPS);
    expect(list.querySelector('ol')).not.toBeNull();
  });

  it('is absent without a checklist', () => {
    render(<TaskDetailDrawer item={itemWith({})} onClose={() => {}} />);
    expect(screen.queryByTestId('fix-checklist')).toBeNull();
  });

  it('ignores entries that are not text', () => {
    render(<FixChecklist steps={[]} />);
    expect(screen.queryByTestId('fix-checklist')).toBeNull();
    render(<TaskDetailDrawer item={itemWith({ checklist: ['Do this.', 4, '', null] })} onClose={() => {}} />);
    expect(within(screen.getByTestId('fix-checklist')).getAllByRole('listitem')).toHaveLength(1);
  });
});
