import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  NotebookPen,
  Clock, User, Calendar, Tag, Bot, Loader2,
  ArrowRight, RotateCcw, Archive, Search, CheckCircle2, ShieldCheck,
  ChevronDown, ChevronRight, Play, SkipForward, XCircle, AlertTriangle,
  RefreshCw, BookOpen, ShieldAlert, Wrench, ArrowUpCircle,
} from 'lucide-react';
import { DrawerShell } from '../../components/primitives/DrawerShell';
import { Badge } from '../../components/primitives/Badge';
import { Button } from '../../components/primitives/Button';
import { Tooltip } from '../../components/primitives/Tooltip';
import { ConfirmDialog } from '../../components/feedback/ConfirmDialog';
import { formatRelative, formatDate } from '../../engine/format';
import {
  createRunbookFromItem,
  fetchInboxInvestigation,
  recordInboxStep,
  type InboxItem,
  type InvestigationReport,
} from '../../engine/inboxApi';
import { useInboxStore } from '../../store/inboxStore';
import { askPulse } from '../../engine/askPulse';
import { useUIStore } from '../../store/uiStore';
import { useActionPlanStore, resolveStepStatus, isStepDone, type ActionPlanStep } from '../../store/actionPlanStore';
import { InboxLifecycleStepper } from './InboxLifecycle';
import { DurableApprovalPanel, DurableRunStarter } from './DurableRunControls';
import { EvidenceList } from '../incidents/shared/EvidenceList';
import { resourceDetailUrl } from '../../engine/gvr';
import { proposalForItem, useApprovalsStore } from '../../store/approvalsStore';
import { ProposalActions, type ProposalOutcome } from './ProposedFixes';
import { AskPulseButton, useAskPulseBlockedReason, useIsRemoteCluster } from '../../components/agent/AskPulseButton';
import type { ResourceContext } from '../../engine/agentClient';
import { withFindingRef } from '../../engine/findingContext';
import { AI_ACCENT } from '../../components/agent/aiTokens';
import { cn } from '@/lib/utils';
import { isSilenceable, SilenceButton } from './SilenceAction';

/** Where an inbox item's resource opens: the cluster's ClusterVersion is managed on Admin › Updates. */
function inboxResourceUrl(r: { kind: string; name: string; namespace?: string }): string {
  if (r.kind === 'ClusterVersion' && r.name === 'version') return '/admin?tab=updates';
  return resourceDetailUrl({ kind: r.kind, metadata: { name: r.name, namespace: r.namespace } });
}

const UPDATES_LINK = '/admin?tab=updates';
const UPDATE_GENERATORS = new Set(['upgrade_available', 'upgrade_api_removals']);
/** Operators › Needs approval, where a pending InstallPlan (gen_operator_approvals) is approved. */
const OPERATOR_APPROVALS_LINK = '/operators?view=approvals';

/**
 * The page an item asks to be opened on. `metadata.ui_link` is item data, so
 * only a same-app path is followed: it must start with one "/" (not "//" or
 * "/\\", which browsers treat as another host) and contain no control
 * characters. Update items created before the agent sent ui_link fall back to
 * their generator.
 */
function itemUiLink(item: Pick<InboxItem, 'metadata'>): { to: string; label: string } | null {
  const raw = item.metadata?.ui_link;
  const safe = typeof raw === 'string' && /^\/(?![/\\])/.test(raw) && !/[\u0000-\u001f\u007f]/.test(raw) ? raw : null;
  const generator = String(item.metadata?.generator || '');
  const to = safe ?? (UPDATE_GENERATORS.has(generator) ? UPDATES_LINK : generator === 'operator_approvals' ? OPERATOR_APPROVALS_LINK : null);
  if (!to) return null;
  if (to === UPDATES_LINK || to.startsWith(`${UPDATES_LINK}&`)) return { to, label: 'Open Updates' };
  if (to === OPERATOR_APPROVALS_LINK) return { to, label: 'Open Needs approval' };
  return { to, label: 'Open in Pulse' };
}

function formatDueDate(ts: number): string {
  return formatDate(ts * 1000);
}

function buildInvestigatePrompt(item: InboxItem): string {
  const resources = item.resources.map((r) => `${r.kind}/${r.name}`).join(', ');
  const ns = item.namespace ? ` in namespace ${item.namespace}` : '';
  return `Investigate: ${item.title}${ns}. ${item.summary || ''} Resources: ${resources}`.trim();
}

/**
 * The item's first resource with the ids of its finding and investigation,
 * so "Ask Pulse to investigate" starts from the investigation the drawer
 * shows instead of from zero. The investigation's finding id is the item's
 * `finding_id`, or the item id for an item the monitor did not raise.
 * Undefined for an item about no resource.
 */
export function investigateContext(item: InboxItem): ResourceContext | undefined {
  const r = item.resources?.[0];
  if (!r?.kind || !r.name) return undefined;
  const investigationId = typeof item.metadata?.investigation_id === 'string' ? item.metadata.investigation_id : undefined;
  const findingId = item.finding_id ?? (investigationId ? item.id : undefined);
  return withFindingRef({ kind: r.kind, name: r.name, namespace: r.namespace || undefined }, { findingId, investigationId });
}

function buildStepPrompt(item: InboxItem, step: ActionPlanStep): string {
  const base = `Execute action plan step for "${item.title}": ${step.title}. ${step.description}`;
  if (step.tool && step.tool_input) {
    return `${base} Use tool ${step.tool} with input: ${JSON.stringify(step.tool_input)}`;
  }
  return base;
}


function CollapsibleSection({
  title,
  subtitle,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div>
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 text-left group"
      >
        {open
          ? <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          : <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
        }
        <div className="min-w-0">
          <span className="text-xs font-medium text-slate-300 group-hover:text-slate-100 transition-colors">
            {title}
          </span>
          <p className="text-[10px] text-faint leading-tight">{subtitle}</p>
        </div>
      </button>
      {open && <div className="mt-2 ml-5">{children}</div>}
    </div>
  );
}


function RiskBadge({ risk }: { risk: 'low' | 'medium' | 'high' }) {
  const variant = risk === 'high' ? 'error' : risk === 'medium' ? 'warning' : 'success';
  return <Badge variant={variant} size="sm">{risk}</Badge>;
}


function StepStatusIcon({ status }: { status: ActionPlanStep['status'] }) {
  switch (status) {
    case 'complete':
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    case 'failed':
      return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
    case 'running':
      return <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" />;
    case 'skipped':
      return <SkipForward className="w-4 h-4 text-slate-600 shrink-0" />;
    default:
      return <div className="w-4 h-4 rounded-full border-2 border-slate-600 shrink-0" />;
  }
}


function ActionPlanSection({
  steps,
  item,
  onClose,
}: {
  steps: ActionPlanStep[];
  item: InboxItem;
  onClose: () => void;
}) {
  const execution = useActionPlanStore((s) => s.execution);

  const getStatus = (idx: number): ActionPlanStep['status'] => {
    if (execution && execution.itemId === item.id) {
      return resolveStepStatus(execution, idx);
    }
    return steps[idx]?.status ?? 'pending';
  };

  const ensureExecution = () => {
    const ps = useActionPlanStore.getState();
    if (ps.execution && ps.execution.itemId !== item.id) {
      useUIStore.getState().addToast({
        type: 'warning',
        title: `Replaced tracker for "${ps.execution.itemTitle}"`,
      });
    }
    if (!ps.execution || ps.execution.itemId !== item.id) {
      ps.startExecution(item.id, item.title, steps);
    }
  };

  const advanceToInProgress = () => {
    if (item.status === 'claimed') {
      useInboxStore.getState().advanceStatus(item.id, 'in_progress');
    }
  };

  // Inbox steps come from the agent: local data, so this matches the step's Ask Pulse gate.
  const stepBlocked = useAskPulseBlockedReason(true);
  const openAgentWithPrompt = (prompt: string, stepIdx: number) => {
    ensureExecution();
    useActionPlanStore.getState().startStep(stepIdx);
    advanceToInProgress();
    recordInboxStep(item.id, 'execute', stepIdx, steps[stepIdx]?.title ?? '').catch(() => {});
    askPulse(prompt);
    onClose();
  };

  const handleSkip = (idx: number, title: string) => {
    ensureExecution();
    useActionPlanStore.getState().setStepStatus(idx, 'skipped');
    recordInboxStep(item.id, 'skip', idx, title).catch(() => {});
    useUIStore.getState().addToast({ type: 'success', title: `Skipped: ${title}` });
  };

  return (
    <div className="rounded-lg border border-emerald-800/50 bg-emerald-950/20 p-3 space-y-3">
      <div>
        <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
          <Play className="w-3.5 h-3.5" />
          Action Plan
        </div>
        <p className="text-[10px] text-faint mt-0.5 ml-5">How to fix it</p>
      </div>

      <ol className="space-y-2">
        {steps.map((step, idx) => {
          const status = getStatus(idx);
          const isDone = isStepDone(status);
          const isFailed = status === 'failed';
          const isRunning = status === 'running';
          const canAct = status === 'pending' || status === 'failed';

          return (
            <li
              key={idx}
              className={`rounded-md border p-2.5 space-y-1.5 ${
                isFailed
                  ? 'border-red-800/50 bg-red-950/10'
                  : isDone
                    ? 'border-slate-700/30 bg-slate-900/30 opacity-60'
                    : isRunning
                      ? 'border-blue-800/50 bg-blue-950/10'
                      : 'border-slate-700/50 bg-slate-900/50'
              }`}
            >
              <div className="flex items-start gap-2">
                <span className="text-xs font-mono text-faint mt-0.5 shrink-0 w-4 text-right">
                  {idx + 1}.
                </span>
                <StepStatusIcon status={status} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-sm font-medium ${isDone ? 'text-faint line-through' : 'text-slate-200'}`}>
                      {step.title}
                    </span>
                    <RiskBadge risk={step.risk} />
                    {step.tool && (
                      <Tooltip content={`Tool: ${step.tool}`}>
                        <Badge variant="outline" size="sm" className="font-mono">
                          {step.tool}
                        </Badge>
                      </Tooltip>
                    )}
                  </div>
                  <p className="text-xs text-faint mt-0.5">{step.description}</p>
                </div>
              </div>

              {canAct && (
                <div className="flex items-center gap-1.5 ml-10">
                  {step.tool ? (
                    <Tooltip content={stepBlocked ?? 'Open agent chat with tool context pre-filled'}>
                      <Button
                        size="sm"
                        disabled={!!stepBlocked}
                        onClick={() => openAgentWithPrompt(buildStepPrompt(item, step), idx)}
                      >
                        <Play className="w-3 h-3" />
                        {isFailed ? 'Retry' : 'Execute'}
                      </Button>
                    </Tooltip>
                  ) : (
                    <>
                      <AskPulseButton onAsk={() => openAgentWithPrompt(buildStepPrompt(item, step), idx)} localData />
                      {isFailed && <span className="text-xs text-amber-300" data-testid="step-retry-cue">Failed — ask again to retry</span>}
                    </>
                  )}
                  {!isFailed && (
                    <Tooltip content="Skip this step">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleSkip(idx, step.title)}
                      >
                        <SkipForward className="w-3 h-3" />
                        Skip
                      </Button>
                    </Tooltip>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <div className="text-[10px] text-faint flex items-center gap-1">
        <span>{steps.filter((_, i) => getStatus(i) === 'complete').length}/{steps.length} steps complete</span>
      </div>
    </div>
  );
}


/**
 * Suspected prompt injection the agent saw in cluster data and did not follow.
 * Kept out of the cause on purpose; shown beside it, in a warning style, so a
 * person knows someone tried to steer the agent.
 */
export function SecurityNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <div role="alert" className="rounded-md border border-orange-700/60 bg-orange-950/30 p-2.5 space-y-1">
      <div className="flex items-center gap-1.5 text-xs font-medium text-orange-300">
        <ShieldAlert className="w-3.5 h-3.5" />
        Suspected prompt injection — not followed
      </div>
      <ul className="space-y-0.5 text-xs text-orange-200/90 list-disc ml-5">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
}

/**
 * The fix steps a finding carries as `metadata.checklist` (pulse-agent's
 * cloud_credentials scanner, one step per entry, in order). The summary has the
 * same steps as one paragraph; this is the version a person can work down.
 */
export function FixChecklist({ steps }: { steps: string[] }) {
  if (steps.length === 0) return null;
  return (
    <div data-testid="fix-checklist">
      <h3 className="text-xs font-medium text-slate-300 mb-1.5">How to fix it</h3>
      <ol className="space-y-1.5 text-sm text-slate-300 list-decimal ml-5 marker:text-faint">
        {steps.map((step, i) => (
          <li key={i} className="pl-1 leading-relaxed whitespace-pre-wrap break-words">{step}</li>
        ))}
      </ol>
    </div>
  );
}

/** A fix the agent proposed for this item's finding, answerable here. */
function PendingFixPanel({ item }: { item: InboxItem }) {
  const proposal = useApprovalsStore((s) => proposalForItem(s.proposals, item));
  const [outcome, setOutcome] = useState<ProposalOutcome | null>(null);
  if (outcome) {
    return (
      <div className={`rounded-lg border p-3 text-sm ${outcome.ok ? 'border-slate-700 text-slate-300' : 'border-red-800/50 text-red-300'}`}>
        {outcome.message}
      </div>
    );
  }
  if (!proposal) return null;
  const description = typeof proposal.input?.fixDescription === 'string' ? proposal.input.fixDescription : '';
  return (
    <div className="rounded-lg border border-orange-700/50 bg-orange-950/20 p-3 space-y-2">
      <div className="flex items-center gap-2 text-xs font-medium text-orange-300">
        <Wrench className="w-3.5 h-3.5" />
        A proposed fix is waiting on you
      </div>
      <p className="text-sm text-slate-300">{description || proposal.reasoning}</p>
      {proposal.explainedBy && (
        <p className="text-xs text-amber-400/90">
          Symptom of {proposal.explainedBy} — fixing this treats the symptom, not the cause.
        </p>
      )}
      <div className="flex justify-end">
        <ProposalActions action={proposal} onOutcome={setOutcome} />
      </div>
    </div>
  );
}

export function InvestigationCard({ report, securityNotes = [] }: { report: InvestigationReport; securityNotes?: string[] }) {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const confidencePct = Math.round(report.confidence * 100);

  return (
    <div className="rounded-lg border border-blue-800/50 bg-blue-950/20 p-3 space-y-3">
      <div className="flex items-center gap-2 text-xs font-medium text-blue-400">
        <Search className="w-3.5 h-3.5" />
        Investigation Results
        <span className="ml-auto text-faint">{confidencePct}% confidence</span>
      </div>
      <div className="w-full bg-slate-800 rounded-full h-1.5">
        <div
          className="bg-blue-500 h-1.5 rounded-full transition-all"
          style={{ width: `${confidencePct}%` }}
        />
      </div>
      <SecurityNotes notes={securityNotes} />
      {report.summary && (
        <p className="text-sm text-slate-300">{report.summary}</p>
      )}
      {(report.suspected_cause || report.suspectedCause) && (
        <div className="text-sm">
          <span className="text-faint">Suspected cause: </span>
          <span className="text-amber-300">{report.suspected_cause || report.suspectedCause}</span>
        </div>
      )}
      {(report.recommended_fix || report.recommendedFix) && (
        <div className="text-sm">
          <span className="text-faint">Recommended: </span>
          <span className="text-emerald-300">{report.recommended_fix || report.recommendedFix}</span>
        </div>
      )}
      {((report.evidence_detail?.length ?? 0) > 0 || (report.evidence?.length ?? 0) > 0) && (
        <div>
          <button
            onClick={() => setEvidenceOpen(!evidenceOpen)}
            className="text-xs text-faint hover:text-slate-300 transition-colors"
          >
            {evidenceOpen ? 'Hide' : 'Show'} evidence ({report.evidence_detail?.length || report.evidence?.length || 0})
          </button>
          {evidenceOpen && (
            <div className="mt-1">
              <EvidenceList detail={report.evidence_detail} prose={report.evidence} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}


export function TaskDetailDrawer({
  item,
  onClose,
}: {
  item: InboxItem;
  onClose: () => void;
}) {
  const resolve = useInboxStore((s) => s.resolve);
  const claim = useInboxStore((s) => s.claim);
  const dismiss = useInboxStore((s) => s.dismiss);
  const restore = useInboxStore((s) => s.restore);
  const advanceStatus = useInboxStore((s) => s.advanceStatus);
  const navigate = useNavigate();

  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [runbookBusy, setRunbookBusy] = useState(false);
  const [investigation, setInvestigation] = useState<InvestigationReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (item.metadata?.investigation_id) {
      fetchInboxInvestigation(item.id)
        .then((report) => { if (!cancelled) setInvestigation(report); })
        .catch(() => { if (!cancelled) setInvestigation(null); });
    } else {
      setInvestigation(null);
    }
    return () => { cancelled = true; };
  }, [item.id, item.metadata?.investigation_id]);

  const triaged = !!item.metadata?.triaged;
  const triageAssessment = String(item.metadata?.triage_assessment || '');
  const triageAction = String(item.metadata?.triage_action || 'monitor');
  const triageUrgency = String(item.metadata?.triage_urgency || 'can-wait');
  const dismissReason = String(item.metadata?.dismiss_reason || '');
  const actionPlan = (item.metadata?.action_plan ?? null) as ActionPlanStep[] | null;
  const blastRadius = item.metadata?.blast_radius as Record<string, unknown> | undefined;
  const agentError = String(item.metadata?.agent_error || '');
  const securityNotes = Array.from(
    new Set([...stringList(investigation?.security_notes), ...stringList(item.metadata?.security_notes)]),
  );

  // Resource context is for the agent's own cluster: sent only while it is
  // the active one (the agent client refuses it otherwise).
  const remote = useIsRemoteCluster();
  const handleInvestigate = () => {
    if (item.status === 'claimed') advanceStatus(item.id, 'in_progress');
    askPulse(buildInvestigatePrompt(item), remote ? undefined : investigateContext(item));
    onClose();
    const uiState = useUIStore.getState();
    if (window.innerWidth < 1200) {
      uiState.setActiveTab('agent');
    }
  };

  const handleAdvance = (status: string) => advanceStatus(item.id, status);

  const hasInvestigation = Boolean(item.metadata?.investigation_summary || item.metadata?.suspected_cause);

  const handleCreateRunbook = async () => {
    setRunbookBusy(true);
    try {
      const result = await createRunbookFromItem(item.id);
      useUIStore.getState().addToast({
        type: 'success',
        title: `Runbook drafted as skill '${result.skill}'`,
        detail: 'It stays out of routing until approved — review it in Pulse Agent → Skills.',
        action: { label: 'Open Skills', onClick: () => navigate('/agent?tab=skills') },
      });
    } catch (e) {
      useUIStore.getState().addToast({
        type: 'error',
        title: 'Runbook draft failed',
        detail: e instanceof Error ? e.message : 'Unknown error',
      });
    } finally {
      setRunbookBusy(false);
    }
  };

  const handleResolve = () => {
    resolve(item.id);
    const ps = useActionPlanStore.getState();
    if (ps.execution?.itemId === item.id) ps.clearExecution();
  };

  const uiLink = itemUiLink(item);

  return (
    <DrawerShell title={item.title} onClose={onClose}>
      <div className="space-y-4 p-4">
        <InboxLifecycleStepper itemType={item.item_type} status={item.status} />

        {uiLink && (
          <Link
            to={uiLink.to}
            onClick={onClose}
            className="flex items-center gap-2 w-full rounded-lg border border-blue-800/50 bg-blue-950/30 px-3 py-2.5 text-sm font-medium text-blue-300 hover:bg-blue-900/30 transition-colors"
          >
            <ArrowUpCircle className="w-4 h-4" />
            {uiLink.label}
            <ArrowRight className="w-4 h-4 ml-auto" />
          </Link>
        )}

        <Link
          to={`/inbox/${encodeURIComponent(item.id)}`}
          onClick={onClose}
          className="flex items-center gap-2 w-full rounded-lg border border-slate-700 bg-slate-800/40 px-3 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 transition-colors"
        >
          <NotebookPen className="w-4 h-4" />
          Work it as an incident: owner, log, fix and postmortem
          <ArrowRight className="w-4 h-4 ml-auto" />
        </Link>

        {item.view_id && (
          <Link
            to={`/custom/${item.view_id}`}
            onClick={() => {
              if (item.status === 'claimed') advanceStatus(item.id, 'in_progress');
            }}
            className="flex items-center gap-2 w-full rounded-lg border border-blue-800/50 bg-blue-950/30 px-3 py-2.5 text-sm font-medium text-blue-300 hover:bg-blue-900/30 transition-colors"
          >
            <Search className="w-4 h-4" />
            Open Investigation View
            <ArrowRight className="w-4 h-4 ml-auto" />
          </Link>
        )}

        {String(item.metadata?.view_status || '') === 'generating' && !item.view_id && (
          <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/50 px-3 py-2.5 text-sm text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            Building investigation view...
          </div>
        )}

        {String(item.metadata?.view_status || '') === 'failed' && !item.view_id && (
          <div className="flex items-center justify-between rounded-lg border border-red-800/50 bg-red-950/20 px-3 py-2.5 text-sm text-red-400">
            <span>View generation failed</span>
            <Button size="sm" variant="ghost" onClick={() => claim(item.id)}>
              Retry
            </Button>
          </div>
        )}

        {item.status === 'agent_cleared' && dismissReason && (
          <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-3">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-400 mb-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              Agent cleared this item
            </div>
            <p className="text-sm text-slate-300">{dismissReason}</p>
          </div>
        )}

        {item.status === 'agent_reviewing' && (
          <div className={cn('rounded-lg p-3 flex items-center gap-3', AI_ACCENT.panel)}>
            <Loader2 className={cn('w-4 h-4 animate-spin', AI_ACCENT.text)} />
            <span className={cn('text-sm', AI_ACCENT.textStrong)}>Agent is investigating this item...</span>
          </div>
        )}

        {item.status === 'agent_review_failed' && (
          <div className="rounded-lg border border-red-800/50 bg-red-950/30 p-3 space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-red-400">
              <AlertTriangle className="w-3.5 h-3.5" />
              Agent analysis failed
            </div>
            {agentError && (
              <p className="text-sm text-slate-400">{agentError}</p>
            )}
          </div>
        )}

        {item.status !== 'resolved' && item.status !== 'archived' && <PendingFixPanel item={item} />}

        {/* Notes arrive on the item even when the report row cannot be read. */}
        {!investigation && <SecurityNotes notes={securityNotes} />}

        {item.metadata?.generator === 'durable_approvals'
          && typeof item.metadata?.workflow_id === 'string'
          && typeof item.metadata?.phase_id === 'string'
          && item.status !== 'resolved' && item.status !== 'archived' && (
          <DurableApprovalPanel workflowId={item.metadata.workflow_id} phaseId={item.metadata.phase_id} />
        )}

        {item.finding_id && item.status !== 'resolved' && item.status !== 'archived' && (
          <DurableRunStarter itemId={item.id} />
        )}

        <div className="flex items-center gap-2 flex-wrap">
          {item.namespace && (
            <Badge variant="outline">
              <Tag className="w-3 h-3 mr-1" />
              {item.namespace}
            </Badge>
          )}
        </div>

        {/* AI Triage — collapsible */}
        {triaged && (
          <CollapsibleSection
            title="AI Triage"
            subtitle="How urgent is this?"
          >
            <div className={cn('rounded-lg p-3 space-y-2', AI_ACCENT.panel)}>
              <div className={cn('flex items-center gap-2 text-xs font-medium', AI_ACCENT.text)}>
                <Bot className="w-3.5 h-3.5" />
                AI Triage
              </div>
              {triageAssessment && (
                <p className="text-sm text-slate-300">{triageAssessment}</p>
              )}
              <div className="flex items-center gap-3 text-xs">
                <Badge variant={
                  triageAction === 'investigate' ? 'warning' :
                  triageAction === 'dismiss' ? 'info' : 'default'
                }>
                  {triageAction}
                </Badge>
                <Badge variant={
                  triageUrgency === 'immediate' ? 'error' :
                  triageUrgency === 'soon' ? 'warning' : 'default'
                }>
                  {triageUrgency}
                </Badge>
              </div>
            </div>
          </CollapsibleSection>
        )}

        {/* Investigation — collapsible */}
        {investigation && (
          <CollapsibleSection
            title="Investigation"
            subtitle="What's the root cause?"
          >
            <InvestigationCard report={investigation} securityNotes={securityNotes} />
          </CollapsibleSection>
        )}

        {/* Action Plan — always expanded when present */}
        {actionPlan && actionPlan.length > 0 && (
          <ActionPlanSection steps={actionPlan} item={item} onClose={onClose} />
        )}

        {/* Blast Radius — collapsible */}
        {blastRadius && (
          <CollapsibleSection
            title="Blast Radius"
            subtitle="What else could be affected?"
          >
            <div className="rounded-lg border border-amber-800/50 bg-amber-950/20 p-3 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-amber-400">
                <AlertTriangle className="w-3.5 h-3.5" />
                Blast Radius
              </div>
              {typeof blastRadius.summary === 'string' && blastRadius.summary && (
                <p className="text-sm text-slate-300">{blastRadius.summary}</p>
              )}
              {Array.isArray(blastRadius.affected) && blastRadius.affected.length > 0 && (
                <ul className="space-y-1 text-xs text-slate-400">
                  {(blastRadius.affected as Array<{ kind?: string; name?: string }>).map((a, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="text-amber-600 mt-0.5">&#8226;</span>
                      <span>{a.kind ? `${a.kind}/` : ''}{a.name || String(a)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {blastRadius.score != null && (
                <div className="text-xs text-faint">
                  Impact score: <span className="text-amber-300">{String(blastRadius.score)}</span>
                </div>
              )}
            </div>
          </CollapsibleSection>
        )}

        {item.summary && !triageAssessment && (
          <p className="text-sm text-slate-400 leading-relaxed">{item.summary}</p>
        )}

        <FixChecklist steps={stringList(item.metadata?.checklist)} />

        <div className="space-y-2 text-sm text-faint">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4" />
            <span>Created {formatRelative(item.created_at * 1000)}</span>
          </div>
          {item.due_date && (
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span>Due {formatDueDate(item.due_date)}</span>
            </div>
          )}
          {item.claimed_by && (
            <div className="flex items-center gap-2">
              <User className="w-4 h-4" />
              <span>Claimed by {item.claimed_by}</span>
            </div>
          )}
        </div>

        {item.resources.length > 0 && (
          <div>
            <h3 className="text-xs font-medium text-faint uppercase mb-2">Resources</h3>
            <div className="space-y-1">
              {item.resources.map((r, i) => (
                <div key={i} className="text-sm">
                  <Link
                    to={inboxResourceUrl(r)}
                    onClick={onClose}
                    className="text-blue-400 hover:underline"
                  >
                    {r.kind}/{r.name}
                  </Link>
                  {r.namespace && <span className="text-faint ml-1">({r.namespace})</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Forward buttons — sticky footer so they're always visible */}
        <div className="flex flex-wrap gap-2 pt-4 border-t border-slate-800 sticky bottom-0 bg-slate-900 pb-4 -mb-4 z-10">
          {/* From a firing alert or a monitor finding: Pulse proposes the
              narrowest silence and the chat confirmation card creates it. */}
          {isSilenceable(item) && item.status !== 'resolved' && item.status !== 'archived' && (
            <SilenceButton id={item.id} what="Inbox item" context={remote ? undefined : investigateContext(item)} onAsked={onClose} showReason />
          )}
          {item.status === 'new' && (
            <AskPulseButton size="md" suffix="to investigate" onAsk={handleInvestigate} localData />
          )}

          {/* Closure for chronic work: an investigated item can leave the
              queue as a durable skill instead of returning as a fresh
              incident. The draft lands unreviewed in Pulse Agent → Skills. */}
          {hasInvestigation && (
            <Button size="sm" variant="ghost" onClick={handleCreateRunbook} disabled={runbookBusy}>
              <BookOpen className="w-4 h-4 mr-1" />
              {runbookBusy ? 'Drafting…' : 'Create Runbook'}
            </Button>
          )}

          {item.status === 'agent_reviewing' && (
            <>
              <Button size="sm" variant="ghost" onClick={() => { advanceStatus(item.id, 'triaged'); claim(item.id); }}>
                <CheckCircle2 className="w-4 h-4 mr-1" />
                Skip AI — Claim Now
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                <Archive className="w-4 h-4 mr-1" />
                Dismiss
              </Button>
            </>
          )}

          {item.status === 'agent_review_failed' && (
            <>
              <Button size="sm" onClick={() => handleAdvance('new')}>
                <RefreshCw className="w-4 h-4 mr-1" />
                Retry Agent Analysis
              </Button>
              <AskPulseButton size="md" suffix="to investigate" onAsk={handleInvestigate} localData />
              <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                <Archive className="w-4 h-4 mr-1" />
                Dismiss
              </Button>
            </>
          )}

          {item.status === 'agent_cleared' && (
            <>
              <Button size="sm" onClick={() => restore(item.id)}>
                <RotateCcw className="w-4 h-4 mr-1" />
                Restore to Inbox
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                <Archive className="w-4 h-4 mr-1" />
                Archive
              </Button>
            </>
          )}

          {item.status === 'triaged' && (
            <>
              <Tooltip content="Take ownership — the agent will generate an investigation view for you">
                <Button size="sm" onClick={() => claim(item.id)}>
                  <CheckCircle2 className="w-4 h-4 mr-1" />
                  Claim
                </Button>
              </Tooltip>
              <AskPulseButton size="md" suffix="to investigate" onAsk={handleInvestigate} localData />
              <Tooltip content="Reset to new — agent will re-triage">
                <Button size="sm" variant="ghost" onClick={() => handleAdvance('new')}>
                  <RotateCcw className="w-4 h-4 mr-1" />
                  Reset
                </Button>
              </Tooltip>
              <Tooltip content="Archive — will be deleted after 30 days">
                <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                  <Archive className="w-4 h-4 mr-1" />
                  Dismiss
                </Button>
              </Tooltip>
            </>
          )}

          {item.status === 'claimed' && (
            <>
              <AskPulseButton size="md" suffix="to investigate" onAsk={handleInvestigate} localData />
              <Tooltip content="Mark as resolved">
                <Button size="sm" variant="ghost" onClick={handleResolve}>
                  <CheckCircle2 className="w-4 h-4 mr-1" />
                  Resolve
                </Button>
              </Tooltip>
              <Tooltip content="Reset to new — unclaim and re-triage">
                <Button size="sm" variant="ghost" onClick={() => handleAdvance('new')}>
                  <RotateCcw className="w-4 h-4 mr-1" />
                  Reset
                </Button>
              </Tooltip>
              <Tooltip content="Archive — will be deleted after 30 days">
                <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                  <Archive className="w-4 h-4 mr-1" />
                  Dismiss
                </Button>
              </Tooltip>
            </>
          )}

          {item.status === 'in_progress' && (
            <>
              <Tooltip content="Mark this item as resolved">
                <Button size="sm" onClick={handleResolve}>
                  <CheckCircle2 className="w-4 h-4 mr-1" />
                  Resolve
                </Button>
              </Tooltip>
              <AskPulseButton size="md" suffix="to investigate" onAsk={handleInvestigate} localData />
              <Tooltip content="Reset to new — start over">
                <Button size="sm" variant="ghost" onClick={() => handleAdvance('new')}>
                  <RotateCcw className="w-4 h-4 mr-1" />
                  Reset
                </Button>
              </Tooltip>
              <Tooltip content="Archive — will be deleted after 30 days">
                <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                  <Archive className="w-4 h-4 mr-1" />
                  Dismiss
                </Button>
              </Tooltip>
            </>
          )}

          {item.status === 'archived' && (
            // The confirm dialog promises "you can restore it later"; there
            // was no control to do it, though the store and endpoint existed.
            <Tooltip content="Restore — put it back in the active inbox">
              <Button size="sm" onClick={() => restore(item.id)}>
                <RotateCcw className="w-4 h-4 mr-1" />
                Restore
              </Button>
            </Tooltip>
          )}

          {item.status === 'resolved' && (
            <>
              <Tooltip content="Reopen — send back to new for re-triage">
                <Button size="sm" variant="ghost" onClick={() => handleAdvance('new')}>
                  <RotateCcw className="w-4 h-4 mr-1" />
                  Reopen
                </Button>
              </Tooltip>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>
                <Archive className="w-4 h-4 mr-1" />
                Archive
              </Button>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDismiss}
        onClose={() => setConfirmDismiss(false)}
        onConfirm={() => {
          dismiss(item.id);
          const ps = useActionPlanStore.getState();
          if (ps.execution?.itemId === item.id) ps.clearExecution();
          setConfirmDismiss(false);
          onClose();
        }}
        title="Dismiss item?"
        description="This item will be archived and removed from your active inbox. You can restore it later if needed."
        confirmLabel="Dismiss"
        variant="warning"
      />
    </DrawerShell>
  );
}
