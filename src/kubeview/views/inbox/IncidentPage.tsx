/**
 * An inbox item worked as an incident (JTBD "run an incident to closure"):
 * who owns it, what caused it, what was fixed and whether the fix held, one
 * log of everything people did (in Pulse or outside it), and a postmortem
 * whose follow-ups become Inbox tasks linked to the incident.
 *
 * Everything shown comes from the agent: the item, its investigation, the
 * fix history for its finding, and the incident log (pulse-agent
 * `incident.py`). The postmortem draft is assembled by the agent from those
 * records without a model; the person edits it before publishing. On an
 * agent without the incident log the page says so and still shows the cause
 * and fixes.
 */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Trash2, UserPlus } from 'lucide-react';
import { fetchInboxItem, fetchInboxInvestigation, claimInboxItem, type InboxItem } from '../../engine/inboxApi';
import { fetchFixHistory, verificationStatusLabel, type ActionRecord } from '../../engine/fixHistory';
import {
  addNote, assignItem, fetchActivity, fetchPostmortem, publishPostmortem, validAssignee,
  IncidentUnsupportedError, type ActivityEntry, type FollowUp,
} from '../../engine/incidentApi';
import { Button } from '../../components/primitives/Button';
import { LoadError } from '../../components/primitives/LoadError';
import { AskPulseButton } from '../../components/agent/AskPulseButton';
import { formatRelative } from '../../engine/format';
import { InvestigationCard } from './TaskDetailDrawer';
import { RollbackFixDialog } from '../incidents/RollbackFixDialog';

function Section({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

const SEVERITY: Record<string, string> = {
  critical: 'bg-red-900/60 text-red-200 border-red-700',
  warning: 'bg-amber-900/50 text-amber-200 border-amber-700',
  info: 'bg-slate-800 text-slate-300 border-slate-600',
};

function clock(ts: number): string {
  const d = new Date(ts * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function duration(seconds: number): string {
  const m = Math.max(0, Math.floor(seconds / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function IncidentPage() {
  const { itemId = '' } = useParams();
  const qc = useQueryClient();
  const item = useQuery({ queryKey: ['incident', 'item', itemId], queryFn: () => fetchInboxItem(itemId), retry: false });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['incident'] });
    void qc.invalidateQueries({ queryKey: ['inbox'] });
  };

  if (item.isError) return <div className="p-6"><LoadError title="This inbox item could not be loaded" error={item.error} onRetry={() => item.refetch()} /></div>;
  if (!item.data) return <p className="flex items-center gap-2 p-6 text-sm text-faint"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  const it = item.data;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-6">
      <nav className="text-xs text-faint"><Link to="/inbox" className="hover:text-slate-300">Inbox</Link> / {it.title}</nav>
      <IncidentHeader item={it} onChanged={refresh} />
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-4">
          <CauseSection item={it} />
          <FixSection item={it} />
          <PostmortemSection item={it} onChanged={refresh} />
        </div>
        <LogSection item={it} onChanged={refresh} />
      </div>
    </div>
  );
}

function IncidentHeader({ item, onChanged }: { item: InboxItem; onChanged: () => void }) {
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = item.status !== 'resolved' && item.status !== 'archived';
  const end = item.resolved_at ?? Math.floor(Date.now() / 1000);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); setAssignee(''); onChanged(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const invalid = assignee !== '' && !validAssignee(assignee.trim());

  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold text-slate-50">{item.title}</h1>
        {item.severity && <span className={`rounded border px-1.5 py-0.5 text-xs ${SEVERITY[item.severity] ?? SEVERITY.info}`}>{item.severity}</span>}
        <span className="rounded border border-slate-700 px-1.5 py-0.5 text-xs text-slate-300">{item.status.replace(/_/g, ' ')}</span>
      </div>
      <p className="text-xs text-faint">
        Opened {clock(item.created_at)} by {item.created_by === 'system:monitor' ? 'the monitor' : item.created_by}
        {item.namespace ? ` · ${item.namespace}` : ''} · {open ? `open ${duration(end - item.created_at)}` : `resolved after ${duration(end - item.created_at)}`}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-slate-300">Owner <span className="font-medium text-slate-100">{item.claimed_by ?? 'nobody'}</span></span>
        {open && (
          <>
            {!item.claimed_by && <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => claimInboxItem(item.id))}>Take it</Button>}
            <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (assignee.trim() && !invalid) void run(() => assignItem(item.id, assignee.trim())); }}>
              <label className="sr-only" htmlFor="assignee">Assign to</label>
              <input id="assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="user or group:name"
                className="w-44 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200" aria-invalid={invalid} />
              <Button size="sm" variant="secondary" type="submit" disabled={busy || !assignee.trim() || invalid}><UserPlus className="h-3.5 w-3.5" /> Assign</Button>
            </form>
            <span className="text-[11px] text-faint">Pulse does not notify them; tell them yourself.</span>
          </>
        )}
        <span className="ml-auto">
          <AskPulseButton localData
            prompt={() => `About the incident "${item.title}" (inbox item ${item.id}${item.namespace ? `, namespace ${item.namespace}` : ''}): what should I check next?`} />
        </span>
      </div>
      {invalid && <p className="text-xs text-amber-300">A user name, or group:name (letters, digits, . _ @ : + -).</p>}
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
    </header>
  );
}

function CauseSection({ item }: { item: InboxItem }) {
  const q = useQuery({ queryKey: ['incident', 'investigation', item.id], queryFn: () => fetchInboxInvestigation(item.id), retry: false });
  const alternatives = q.data?.alternatives_considered ?? q.data?.alternativesConsidered ?? [];
  return (
    <Section title="Cause">
      {q.isError ? <LoadError title="The investigation could not be loaded" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <p className="text-xs text-faint">Loading…</p>
        : !q.data || !(q.data.summary || q.data.suspected_cause || q.data.suspectedCause) ? (
          <p className="text-xs text-slate-400">No investigation yet. Open the item in the Inbox and run Investigate, or write the cause in the log.</p>
        ) : (
          <>
            <InvestigationCard report={q.data} securityNotes={q.data.security_notes ?? []} />
            {alternatives.length > 0 && (
              <p className="mt-2 text-xs text-slate-400"><span className="text-faint">Also considered (ruled out): </span>{alternatives.join(' · ')}</p>
            )}
          </>
        )}
    </Section>
  );
}

function FixSection({ item }: { item: InboxItem }) {
  const [rollback, setRollback] = useState<ActionRecord | null>(null);
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['incident', 'fixes', item.finding_id],
    enabled: !!item.finding_id,
    // Older agents ignore finding_id, so filter here as well.
    queryFn: async () => (await fetchFixHistory({ filters: { findingId: item.finding_id!, since: (item.created_at - 3600) * 1000 } })).actions
      .filter((a) => a.findingId === item.finding_id),
    retry: false,
  });
  if (!item.finding_id) return null;
  return (
    <Section title="Fix">
      {q.isError ? <LoadError title="Fix history could not be loaded" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <p className="text-xs text-faint">Loading…</p>
        : (q.data ?? []).length === 0 ? <p className="text-xs text-faint">No fix has been proposed or applied for this finding.</p>
        : (
          <ul className="flex flex-col gap-3">
            {q.data!.map((a) => {
              const held = a.verificationStatus === 'verified';
              const notHeld = a.verificationStatus === 'still_failing' || a.verificationStatus === 'verified_then_recurred';
              return (
                <li key={a.id} className="rounded border border-slate-800 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-slate-200">{a.tool}</span>
                    <span className="text-slate-400">{a.status.replace(/_/g, ' ')} · {new Date(a.timestamp).toLocaleString()}</span>
                    {a.verificationStatus && (
                      <span className={held ? 'text-emerald-300' : notHeld ? 'text-red-300' : 'text-slate-400'}>{verificationStatusLabel(a.verificationStatus)}</span>
                    )}
                    {a.status === 'completed' && a.rollbackAvailable && (
                      <Button className="ml-auto" size="sm" variant="secondary" onClick={() => setRollback(a)}>Roll back this fix…</Button>
                    )}
                  </div>
                  {a.reasoning && <p className="mt-1 text-slate-300">{a.reasoning}</p>}
                  {a.verificationEvidence && <p className="mt-1 text-faint">{a.verificationEvidence}</p>}
                  {a.error && <p className="mt-1 text-red-300">{a.error}</p>}
                </li>
              );
            })}
          </ul>
        )}
      {rollback && (
        <RollbackFixDialog action={rollback} onClose={() => setRollback(null)}
          onRolledBack={() => { setRollback(null); void qc.invalidateQueries({ queryKey: ['incident'] }); }} />
      )}
    </Section>
  );
}

interface FollowUpRow { title: string; assignee: string; due: string }

function PostmortemSection({ item, onChanged }: { item: InboxItem; onChanged: () => void }) {
  const q = useQuery({ queryKey: ['incident', 'postmortem', item.id], queryFn: () => fetchPostmortem(item.id), retry: false });
  const [text, setText] = useState<string | null>(null);
  const [rows, setRows] = useState<FollowUpRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string[]>([]);

  // Start from the published text, else the draft, once; later refetches do not overwrite edits.
  useEffect(() => {
    if (text === null && q.data) setText(q.data.published?.text ?? q.data.draft);
  }, [q.data, text]);

  if (q.error instanceof IncidentUnsupportedError) return <Section title="Postmortem"><p className="text-xs text-slate-400">{q.error.message}</p></Section>;
  if (q.isError) return <Section title="Postmortem"><LoadError title="The postmortem could not be loaded" error={q.error} onRetry={() => q.refetch()} /></Section>;
  if (!q.data || text === null) return <Section title="Postmortem"><p className="text-xs text-faint">Loading…</p></Section>;

  const published = q.data.published;
  const filled = rows.filter((r) => r.title.trim());
  const badAssignee = filled.some((r) => r.assignee.trim() && !validAssignee(r.assignee.trim()));
  const resolved = item.status === 'resolved' || item.status === 'archived';
  const followUps: FollowUp[] = filled.map((r) => ({
    title: r.title.trim(),
    ...(r.assignee.trim() ? { assignee: r.assignee.trim() } : {}),
    ...(r.due ? { due_date: Math.floor(Date.parse(`${r.due}T00:00:00Z`) / 1000) } : {}),
  }));
  const n = followUps.length;
  const tasks = n ? ` and create ${n} task${n === 1 ? '' : 's'}` : '';

  const publish = async (resolve: boolean) => {
    setBusy(true); setError(null);
    try {
      const out = await publishPostmortem(item.id, text, followUps, resolve);
      setCreated((c) => [...c, ...out.follow_up_ids]);
      setRows([]);
      await q.refetch();
      onChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const setRow = (i: number, patch: Partial<FollowUpRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200';

  return (
    <Section title={resolved ? 'Postmortem' : 'Resolve and write the postmortem'}>
      <p className="mb-2 text-xs text-faint">
        {published
          ? `Revision ${published.revision} published by ${published.published_by} ${formatRelative(published.published_at * 1000)}. Edit and republish at any time.`
          : 'Pulse assembled this draft from the item, its investigation and the log. What went well and what hurt are yours to write. Edit before publishing.'}
      </p>
      <label className="sr-only" htmlFor="pm-text">Postmortem</label>
      <textarea id="pm-text" value={text} onChange={(e) => setText(e.target.value)} rows={14}
        className="w-full rounded border border-slate-700 bg-slate-950 p-2 font-mono text-xs leading-relaxed text-slate-200" />
      {published && text !== published.text && <p className="mt-1 text-[11px] text-amber-300">Edited since revision {published.revision}.</p>}

      <h3 className="mt-3 text-xs font-medium text-slate-300">Follow-ups (each becomes an Inbox task linked to this incident)</h3>
      <div className="mt-1 flex flex-col gap-1">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-1">
            <input aria-label={`Follow-up ${i + 1}`} value={r.title} onChange={(e) => setRow(i, { title: e.target.value })} placeholder="What needs doing" className={`${input} min-w-0 flex-1`} />
            <input aria-label={`Follow-up ${i + 1} owner`} value={r.assignee} onChange={(e) => setRow(i, { assignee: e.target.value })} placeholder="owner (optional)" className={`${input} w-36`} />
            <input aria-label={`Follow-up ${i + 1} due`} type="date" value={r.due} onChange={(e) => setRow(i, { due: e.target.value })} className={`${input} w-36`} />
            <button type="button" aria-label={`Remove follow-up ${i + 1}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} className="p-1 text-faint hover:text-slate-300"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        <button type="button" onClick={() => setRows((rs) => [...rs, { title: '', assignee: '', due: '' }])} className="flex w-fit items-center gap-1 text-xs text-blue-300 hover:underline">
          <Plus className="h-3.5 w-3.5" /> Add follow-up
        </button>
        {published && published.follow_up_ids.length > 0 && (
          <p className="text-[11px] text-faint">Created earlier: {published.follow_up_ids.map((id, i) => <span key={id}>{i > 0 && ', '}<Link to={`/inbox/${encodeURIComponent(id)}`} className="text-blue-300 hover:underline">{id}</Link></span>)}</p>
        )}
      </div>

      {badAssignee && <p className="mt-2 text-xs text-amber-300">An owner must be a user name or group:name.</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      {created.length > 0 && <p className="mt-2 text-xs text-emerald-300">Published. Created {created.length} task{created.length === 1 ? '' : 's'}.</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {resolved ? (
          <Button size="sm" disabled={busy || badAssignee || !text.trim()} onClick={() => publish(false)}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {published ? 'Republish' : 'Publish'}{tasks}</Button>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy || badAssignee || !text.trim()} onClick={() => publish(false)}>Publish{tasks}, keep open</Button>
            <Button size="sm" disabled={busy || badAssignee || !text.trim()} onClick={() => publish(true)}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Resolve, publish{tasks}</Button>
          </>
        )}
      </div>
      {!resolved && <p className="mt-1 text-right text-[11px] text-faint">Resolving makes you the owner if nobody is.</p>}
    </Section>
  );
}

function logLine(e: ActivityEntry): React.ReactNode {
  if (e.kind === 'note') return <>note “{e.text}”</>;
  if (e.kind === 'external_action') return <>ran outside Pulse <code className="font-mono text-slate-200">{e.text}</code></>;
  if (e.kind === 'follow_up_created') return <>created follow-up “{e.text}”</>;
  return e.text;
}

function LogSection({ item, onChanged }: { item: InboxItem; onChanged: () => void }) {
  const q = useQuery({ queryKey: ['incident', 'activity', item.id], queryFn: () => fetchActivity(item.id), refetchInterval: 30_000, retry: false });
  const [text, setText] = useState('');
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    setBusy(true); setError(null);
    try {
      await addNote(item.id, text.trim(), outside ? 'external_action' : 'note');
      setText(''); setOutside(false);
      await q.refetch();
      onChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Section title="Notes and actions">
      {q.error instanceof IncidentUnsupportedError ? <p className="text-xs text-slate-400">{q.error.message}</p>
        : q.isError ? <LoadError title="The log could not be loaded" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <p className="text-xs text-faint">Loading…</p>
        : (
          <>
            <ol className="flex flex-col gap-1.5 text-xs">
              {(q.data ?? []).map((e, i) => (
                <li key={e.id ?? `${e.source}-${i}`} className="flex gap-2">
                  <span className="w-24 shrink-0 text-faint">{clock(e.at)}</span>
                  <span className="text-slate-300">{e.actor && <span className="text-slate-100">{e.actor === 'system:monitor' ? 'Pulse' : e.actor} </span>}{logLine(e)}</span>
                </li>
              ))}
            </ol>
            <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(); }}>
              <label className="sr-only" htmlFor="log-text">Add to the log</label>
              <textarea id="log-text" rows={2} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={outside ? 'The command you ran, e.g. argocd app set payments-app --sync-policy none' : 'Add a note'}
                className={`w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs text-slate-200 ${outside ? 'font-mono' : ''}`} />
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-slate-300">
                  <input type="checkbox" checked={outside} onChange={(e) => setOutside(e.target.checked)} /> I ran a command outside Pulse
                </label>
                <Button className="ml-auto" size="sm" type="submit" disabled={busy || !text.trim()}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Add</Button>
              </div>
              {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
            </form>
          </>
        )}
    </Section>
  );
}
