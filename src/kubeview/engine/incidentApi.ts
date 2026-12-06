/**
 * Incident log, assignment and postmortem for an inbox item (pulse-agent
 * `sre_agent/incident.py`, migration 045).
 *
 * Errors carry the agent's `detail`, so a refused note or follow-up says why.
 * A 404 from these routes on an item that exists means the agent predates
 * them: `IncidentUnsupportedError`.
 */
import { agentFetch, AgentHttpError } from './safeQuery';

const BASE = '/api/agent/inbox';

export type ActivityKind = 'opened' | 'status' | 'note' | 'external_action' | 'assigned' | 'postmortem_published' | 'follow_up_created';

export interface ActivityEntry {
  id?: number;
  at: number;
  actor: string;
  kind: ActivityKind | string;
  text: string;
  source: 'item' | 'audit' | 'log';
  metadata?: Record<string, unknown>;
}

export interface PublishedPostmortem {
  text: string;
  revision: number;
  published_by: string;
  published_at: number;
  follow_up_ids: string[];
}

export interface FollowUp { title: string; assignee?: string; due_date?: number }

export class IncidentUnsupportedError extends Error {
  constructor() {
    super('This agent has no incident log yet. Upgrade pulse-agent to a version with migration 045.');
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await agentFetch(`${BASE}/${path}`, init);
  if (res.ok) return res.json() as Promise<T>;
  let detail = '';
  try {
    const body = await res.json();
    detail = typeof body?.detail === 'string' ? body.detail : '';
  } catch { /* not JSON */ }
  // The agent says "Item not found" for an unknown item; any other 404 is a route it does not have.
  if (res.status === 404 && detail !== 'Item not found') throw new IncidentUnsupportedError();
  throw new AgentHttpError(res.status, detail || `Inbox API error: ${res.status} ${res.statusText}`);
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const enc = encodeURIComponent;

export const fetchActivity = (id: string) => call<{ entries: ActivityEntry[] }>(`${enc(id)}/activity`).then((r) => r.entries);
export const addNote = (id: string, text: string, kind: 'note' | 'external_action') => call<ActivityEntry>(`${enc(id)}/notes`, post({ text, kind }));
export const assignItem = (id: string, assignee: string) => call<ActivityEntry>(`${enc(id)}/assign`, post({ assignee }));
export const fetchPostmortem = (id: string) => call<{ draft: string; published: PublishedPostmortem | null }>(`${enc(id)}/postmortem`);
export const publishPostmortem = (id: string, text: string, followUps: FollowUp[], resolve: boolean) =>
  call<{ postmortem: PublishedPostmortem; follow_up_ids: string[]; resolved: boolean }>(`${enc(id)}/postmortem`, post({ text, follow_ups: followUps, resolve }));

/** Same rule as the agent: a user name, or group:<name>. */
export function validAssignee(v: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._@:+-]{0,252}$/.test(v);
}
