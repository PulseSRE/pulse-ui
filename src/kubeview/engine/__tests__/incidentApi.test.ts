// @vitest-environment jsdom
/**
 * Incident API client: request shapes, the agent's `detail` surfaced on
 * errors, and telling "unknown item" (agent says "Item not found") apart from
 * an agent that has no incident routes (any other 404).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  addNote, assignItem, fetchActivity, fetchPostmortem, publishPostmortem, validAssignee,
  IncidentUnsupportedError,
} from '../incidentApi';
import { AgentHttpError } from '../safeQuery';

function reply(status: number, body: unknown) {
  return vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}
afterEach(() => vi.unstubAllGlobals());

describe('incidentApi', () => {
  it('reads the activity entries', async () => {
    const f = reply(200, { entries: [{ at: 1, actor: 'a', kind: 'opened', text: 'opened', source: 'item' }] });
    vi.stubGlobal('fetch', f);
    expect(await fetchActivity('inb 1')).toHaveLength(1);
    expect(String(f.mock.calls[0][0])).toBe('/api/agent/inbox/inb%201/activity');
  });

  it('posts notes, assignment and the postmortem as JSON', async () => {
    const f = reply(200, {});
    vi.stubGlobal('fetch', f);
    await addNote('i', 'ran kubectl', 'external_action');
    await assignItem('i', 'group:oncall');
    await publishPostmortem('i', 'text', [{ title: 't', assignee: 'bob' }], true);
    const bodies = f.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    expect(bodies).toEqual([
      { text: 'ran kubectl', kind: 'external_action' },
      { assignee: 'group:oncall' },
      { text: 'text', follow_ups: [{ title: 't', assignee: 'bob' }], resolve: true },
    ]);
    expect(f.mock.calls.every((c) => (c[1] as RequestInit).method === 'POST')).toBe(true);
  });

  it('an error carries the agent detail and status', async () => {
    vi.stubGlobal('fetch', reply(422, { detail: 'The note is empty' }));
    const err = await addNote('i', ' ', 'note').catch((e) => e);
    expect(err).toBeInstanceOf(AgentHttpError);
    expect(err.message).toBe('The note is empty');
  });

  it('"Item not found" is an unknown item, not an old agent', async () => {
    vi.stubGlobal('fetch', reply(404, { detail: 'Item not found' }));
    const err = await fetchPostmortem('nope').catch((e) => e);
    expect(err).toBeInstanceOf(AgentHttpError);
    expect(err).not.toBeInstanceOf(IncidentUnsupportedError);
  });

  it('a route 404 means the agent predates the incident log', async () => {
    vi.stubGlobal('fetch', reply(404, { detail: 'Not Found' }));
    await expect(fetchActivity('i')).rejects.toBeInstanceOf(IncidentUnsupportedError);
  });

  it('a non-JSON error still reports the status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad gateway', { status: 502, statusText: 'Bad Gateway' })));
    await expect(fetchActivity('i')).rejects.toThrow(/502/);
  });

  it('validAssignee matches the agent rule', () => {
    for (const ok of ['bob', 'alice@acme.com', 'group:payments-oncall', 'system:serviceaccount:ns:sa']) expect(validAssignee(ok)).toBe(true);
    for (const bad of ['', 'bob smith', '-x', 'a'.repeat(254)]) expect(validAssignee(bad)).toBe(false);
  });
});
