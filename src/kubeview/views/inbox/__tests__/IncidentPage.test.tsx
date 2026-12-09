// @vitest-environment jsdom
/**
 * Incident page: owner and assignment, cause from the investigation, the
 * finding's fixes, the log with notes and outside actions, and publishing a
 * postmortem with follow-ups. Older agents without the incident log get a
 * plain message, not a broken page.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { installFetch, respond, calls, json, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';

const { default: IncidentPage } = await import('../IncidentPage');

const NOW = Math.floor(Date.now() / 1000);
let item: Record<string, unknown>;
let supported = true;
let published: Record<string, unknown> | null = null;
let fixes: unknown[] = [];
let publishFails = false;
let noteFails = false;
let investigation: Record<string, unknown> | null = null;

const writes = () => calls.filter((c) => c.method === 'POST');

beforeEach(() => {
  installFetch();
  supported = true;
  published = null;
  publishFails = false;
  noteFails = false;
  investigation = { id: 'r1', summary: 'Argo sync set DB_POOL_SIZE from 50 to 5.', suspected_cause: 'DB_POOL_SIZE lowered', recommended_fix: 'restore 50', confidence: 0.82, evidence: [], alternatives_considered: ['Database CPU 22% (not saturated)'] };
  item = {
    id: 'inb-1', item_type: 'task', status: 'triaged', title: 'Checkout errors in payments', summary: '', severity: 'critical',
    priority_score: 1, confidence: 0.8, noise_score: 0, namespace: 'payments', resources: [], correlation_key: null,
    claimed_by: null, claimed_at: null, created_by: 'system:monitor', due_date: null, finding_id: 'f-1', view_id: null,
    pinned_by: [], metadata: {}, created_at: NOW - 24 * 60, updated_at: NOW, resolved_at: null, snoozed_until: null,
  };
  fixes = [{
    id: 'act-1', findingId: 'f-1', timestamp: (NOW - 600) * 1000, category: 'config', tool: 'patch_configmap', input: {},
    status: 'completed', beforeState: '', afterState: '', reasoning: 'Restore DB_POOL_SIZE to 50', durationMs: 1,
    rollbackAvailable: true, resources: [], verificationStatus: 'verified', verificationEvidence: '5xx back to 0.3%',
  }, {
    id: 'act-other', findingId: 'f-2', timestamp: (NOW - 600) * 1000, category: 'x', tool: 'delete_pod', input: {},
    status: 'completed', beforeState: '', afterState: '', reasoning: 'not ours', durationMs: 1, rollbackAvailable: false, resources: [],
  }];
  respond((c) => {
    if (!c.url.startsWith('/api/agent/')) return undefined;
    const p = c.url.replace('/api/agent', '');
    if (c.method === 'GET' && p === '/inbox/inb-1') return json(item);
    if (c.method === 'GET' && p === '/inbox/inb-1/investigation') return investigation ? json(investigation) : json({ detail: 'No investigation' }, 404);
    if (c.method === 'POST' && p === '/inbox/inb-1/claim') { item = { ...item, claimed_by: 'alice', status: 'claimed' }; return json({ ok: true }); }
    if (c.method === 'GET' && p.startsWith('/fix-history?')) return json({ actions: fixes, total: fixes.length, page: 1, pageSize: 20 });
    if (!supported && /\/inbox\/inb-1\/(activity|postmortem|notes|assign)/.test(p)) return json({ detail: 'Not Found' }, 404);
    if (c.method === 'GET' && p === '/inbox/inb-1/activity') {
      return json({ entries: [
        { at: NOW - 24 * 60, actor: 'system:monitor', kind: 'opened', text: 'opened', source: 'item' },
        { id: 1, at: NOW - 15 * 60, actor: 'bob', kind: 'note', text: 'PR #388 was meant for staging only', source: 'log' },
      ] });
    }
    if (c.method === 'GET' && p === '/inbox/inb-1/postmortem') return json({ draft: '## Summary\nCheckout errors in payments.', published });
    if (c.method === 'POST' && p === '/inbox/inb-1/notes' && noteFails) return json({ detail: 'The note is longer than 4000 characters' }, 422);
    if (c.method === 'POST' && p === '/inbox/inb-1/postmortem' && publishFails) return json({ detail: 'A follow-up title is empty' }, 422);
    if (c.method === 'POST' && p === '/inbox/inb-1/notes') return json({ id: 2, at: NOW, actor: 'alice', kind: c.body.kind, text: c.body.text }, 201);
    if (c.method === 'POST' && p === '/inbox/inb-1/assign') {
      if (c.body.assignee === 'nobody-here') return json({ detail: 'The item is resolved; restore it before assigning it' }, 409);
      return json({ id: 3, at: NOW, actor: 'alice', kind: 'assigned', text: `assigned to ${c.body.assignee}` });
    }
    if (c.method === 'POST' && p === '/inbox/inb-1/postmortem') {
      published = { text: c.body.text, revision: 1, published_by: 'alice', published_at: NOW, follow_up_ids: ['inb-f1', 'inb-f2'] };
      return json({ postmortem: published, follow_up_ids: ['inb-f1', 'inb-f2'], resolved: c.body.resolve });
    }
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const render = () => renderWithProviders(<Routes><Route path="inbox/:itemId" element={<IncidentPage />} /></Routes>, '/inbox/inb-1');

describe('IncidentPage', () => {
  it('shows the header, the cause with ruled-out alternatives, and only this finding\'s fixes', async () => {
    render();
    expect(await screen.findByRole('heading', { name: 'Checkout errors in payments' })).toBeTruthy();
    expect(screen.getByText(/Opened .* by the monitor · payments · open 24 min/)).toBeTruthy();
    expect(await screen.findByText('Argo sync set DB_POOL_SIZE from 50 to 5.')).toBeTruthy();
    expect(screen.getByText(/Database CPU 22% \(not saturated\)/)).toBeTruthy();
    expect(await screen.findByText('Restore DB_POOL_SIZE to 50')).toBeTruthy();
    expect(screen.queryByText('not ours')).toBeNull();
    expect(screen.getByRole('button', { name: /Roll back this fix/ })).toBeTruthy();
    expect(calls.some((c) => c.url.includes('/fix-history?') && c.url.includes('finding_id=f-1'))).toBe(true);
  });

  it('records a command run outside Pulse in the log', async () => {
    render();
    expect(await screen.findByText(/PR #388 was meant for staging only/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('I ran a command outside Pulse'));
    fireEvent.change(screen.getByLabelText('Add to the log'), { target: { value: 'argocd app set payments-app --sync-policy none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(writes().find((c) => c.url.endsWith('/notes'))?.body).toEqual({ text: 'argocd app set payments-app --sync-policy none', kind: 'external_action' }));
  });

  it('assigns to a group and refuses an invalid name before sending', async () => {
    render();
    const input = await screen.findByLabelText('Assign to');
    fireEvent.change(input, { target: { value: 'bob smith' } });
    expect((screen.getByRole('button', { name: /Assign/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'group:payments-oncall' } });
    fireEvent.click(screen.getByRole('button', { name: /Assign/ }));
    await waitFor(() => expect(writes().find((c) => c.url.endsWith('/assign'))?.body).toEqual({ assignee: 'group:payments-oncall' }));
    expect(screen.getByText(/Pulse does not notify them/)).toBeTruthy();
  });

  it('shows the agent\'s reason when an assignment is refused', async () => {
    render();
    fireEvent.change(await screen.findByLabelText('Assign to'), { target: { value: 'nobody-here' } });
    fireEvent.click(screen.getByRole('button', { name: /Assign/ }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The item is resolved; restore it before assigning it');
  });

  it('publishes the edited postmortem with follow-ups and resolves', async () => {
    render();
    const editor = await screen.findByLabelText('Postmortem');
    expect((editor as HTMLTextAreaElement).value).toContain('Checkout errors in payments.');
    fireEvent.change(editor, { target: { value: '## Summary\n14 minutes of checkout errors.' } });
    fireEvent.click(screen.getByRole('button', { name: /Add follow-up/ }));
    fireEvent.change(screen.getByLabelText('Follow-up 1'), { target: { value: 'Revert DB_POOL_SIZE in Git' } });
    fireEvent.change(screen.getByLabelText('Follow-up 1 owner'), { target: { value: 'bob' } });
    fireEvent.change(screen.getByLabelText('Follow-up 1 due'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: /Add follow-up/ }));
    fireEvent.change(screen.getByLabelText('Follow-up 2'), { target: { value: 'Alert on pg connection wait' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve, publish and create 2 tasks' }));
    await waitFor(() => expect(writes().find((c) => c.url.endsWith('/postmortem'))).toBeTruthy());
    expect(writes().find((c) => c.url.endsWith('/postmortem'))!.body).toEqual({
      text: '## Summary\n14 minutes of checkout errors.',
      follow_ups: [
        { title: 'Revert DB_POOL_SIZE in Git', assignee: 'bob', due_date: Date.parse('2026-12-10T00:00:00Z') / 1000 },
        { title: 'Alert on pg connection wait' },
      ],
      resolve: true,
    });
    expect(await screen.findByText('Published. Created 2 tasks.')).toBeTruthy();
    const section = screen.getByText(/Created earlier/);
    expect(within(section).getByRole('link', { name: 'inb-f1' }).getAttribute('href')).toBe('/inbox/inb-f1');
  });

  it('on an agent without the incident log it says so and still shows cause and fixes', async () => {
    supported = false;
    render();
    await waitFor(() => expect(screen.getAllByText(/no incident log yet/)).toHaveLength(2));
    expect(await screen.findByText('Argo sync set DB_POOL_SIZE from 50 to 5.')).toBeTruthy();
    expect(await screen.findByText('Restore DB_POOL_SIZE to 50')).toBeTruthy();
  });

  it('a refused publish shows the agent\'s reason and keeps the edit', async () => {
    publishFails = true;
    render();
    const editor = await screen.findByLabelText('Postmortem');
    fireEvent.change(editor, { target: { value: 'my edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve, publish' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A follow-up title is empty');
    expect((screen.getByLabelText('Postmortem') as HTMLTextAreaElement).value).toBe('my edit');
    expect(screen.queryByText(/^Published/)).toBeNull();
  });

  it('a failed note keeps the text and says why', async () => {
    noteFails = true;
    render();
    fireEvent.change(await screen.findByLabelText('Add to the log'), { target: { value: 'something long' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The note is longer than 4000 characters');
    expect((screen.getByLabelText('Add to the log') as HTMLTextAreaElement).value).toBe('something long');
  });

  it('Take it claims an unowned incident', async () => {
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Take it' }));
    await waitFor(() => expect(writes().some((c) => c.url.endsWith('/inbox/inb-1/claim'))).toBe(true));
    expect(await screen.findByText('alice')).toBeTruthy();
  });

  it('a resolved incident offers Republish only, and no assignment', async () => {
    item = { ...item, status: 'resolved', resolved_at: NOW, claimed_by: 'alice' };
    published = { text: 'v1', revision: 1, published_by: 'alice', published_at: NOW - 60, follow_up_ids: [] };
    render();
    expect(await screen.findByRole('button', { name: 'Republish' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Resolve, publish/ })).toBeNull();
    expect(screen.queryByLabelText('Assign to')).toBeNull();
    expect(screen.getByText(/Revision 1 published by alice/)).toBeTruthy();
  });

  it('without an investigation it says how to get one', async () => {
    investigation = null;
    render();
    expect(await screen.findByText(/No investigation yet/)).toBeTruthy();
    expect(screen.queryByText(/investigation could not be loaded/)).toBeNull();
  });
});
