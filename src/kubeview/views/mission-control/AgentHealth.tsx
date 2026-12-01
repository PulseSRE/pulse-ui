import type React from 'react';
import { CheckCircle2, XCircle, Shield, ChevronRight, Brain } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card } from '../../components/primitives/Card';
import type { FixHistorySummary, ScannerCoverage, ConfidenceCalibration, CostStats, ReadinessSummary } from '../../engine/analyticsApi';
import type { AgentEvalStatus } from '../../engine/evalStatus';
import { fixActivityLink, fixOutcomeFigures, fixVerificationLink } from '../../engine/fixOutcomes';
import { useNavigateTab } from '../../hooks/useNavigateTab';

function gateColor(passed: boolean | undefined): string {
  if (passed === true) return 'text-emerald-400';
  if (passed === false) return 'text-red-400';
  return 'text-slate-400';
}

interface AgentHealthProps {
  evalStatus: AgentEvalStatus | null | undefined;
  coverage: ScannerCoverage | null;
  fixSummary: FixHistorySummary | null;
  confidence: ConfidenceCalibration | null;
  costStats: CostStats | null;
  readiness: ReadinessSummary | null;
  onOpenScannerDrawer: () => void;
  onOpenEvalDrawer: () => void;
  onOpenMemoryDrawer: () => void;
  onOpenOutcomesDrawer?: () => void;
  memoryPatternCount?: number;
}

export function AgentHealth({
  evalStatus, coverage, fixSummary, confidence, readiness,
  onOpenScannerDrawer, onOpenEvalDrawer, onOpenMemoryDrawer, onOpenOutcomesDrawer,
  memoryPatternCount = 0,
}: AgentHealthProps) {
  return (
    <div>
      <h2 className="text-sm font-semibold text-slate-200 mb-3">Agent Health</h2>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <QualityCard evalStatus={evalStatus} confidence={confidence} onClick={onOpenEvalDrawer} />
        <CoverageCard coverage={coverage} onClick={onOpenScannerDrawer} />
        <OutcomesCard
          fixSummary={fixSummary}
          readiness={readiness}
          memoryPatternCount={memoryPatternCount}
          onMemoryClick={onOpenMemoryDrawer}
          onCardClick={onOpenOutcomesDrawer || onOpenEvalDrawer}
        />
      </div>
    </div>
  );
}

function QualityCard({ evalStatus, confidence, onClick }: { evalStatus: AgentEvalStatus | null | undefined; confidence: ConfidenceCalibration | null; onClick: () => void }) {
  const passed = evalStatus?.quality_gate_passed;
  const avgScore = evalStatus?.release?.average_overall;
  const dims = evalStatus?.release?.dimension_averages || {};

  return (
    <Card onClick={onClick} className="group">
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider">Quality Gate</h3>
          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-slate-400 transition-colors" />
        </div>

        <div className="flex items-center gap-2">
          {passed === true && <CheckCircle2 className="w-5 h-5 text-emerald-400" />}
          {passed === false && <XCircle className="w-5 h-5 text-red-400" />}
          <span className={cn('text-2xl font-bold', gateColor(passed))}>
            {avgScore != null ? `${Math.round(avgScore * 100)}%` : '\u2014'}
          </span>
        </div>

        <div className="space-y-1">
          {Object.entries(dims).slice(0, 4).map(([dim, score]) => (
            <DimensionBar key={dim} label={dim} score={score as number} />
          ))}
        </div>

        {confidence && confidence.rating !== 'insufficient_data' && (
          <div className="flex items-center gap-2 text-xs text-slate-400 pt-1 border-t border-slate-800">
            <Shield className="w-3 h-3" />
            <span>Confidence accuracy: {confidence.accuracy_pct}%</span>
            <span className={cn(
              'px-1.5 py-0.5 rounded-sm text-[10px] font-medium',
              confidence.rating === 'good' ? 'bg-emerald-500/10 text-emerald-400' :
              confidence.rating === 'fair' ? 'bg-amber-500/10 text-amber-400' :
              'bg-red-500/10 text-red-400',
            )}>
              {confidence.rating}
            </span>
          </div>
        )}

        {evalStatus?.release?.blocker_counts && (
          <div className="text-xs text-faint">
            {(evalStatus.release.blocker_counts.policy_violation || 0) + (evalStatus.release.blocker_counts.hallucinated_tool || 0) === 0
              ? '0 policy violations, 0 hallucinated tools'
              : `${evalStatus.release.blocker_counts.policy_violation || 0} violations, ${evalStatus.release.blocker_counts.hallucinated_tool || 0} hallucinated tools`}
          </div>
        )}
      </div>
    </Card>
  );
}

function CoverageCard({ coverage, onClick }: { coverage: ScannerCoverage | null; onClick: () => void }) {
  return (
    <Card onClick={onClick} className="group">
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider">Coverage</h3>
          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-slate-400 transition-colors" />
        </div>

        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-bold text-slate-100">
            {coverage?.coverage_pct != null ? `${coverage.coverage_pct}%` : '\u2014'}
          </span>
          <span className="text-xs text-faint">
            {coverage ? `${coverage.active_scanners} of ${coverage.total_scanners} scanners` : ''}
          </span>
        </div>

        <div className="space-y-1">
          {(coverage?.categories || []).map((cat) => (
            <div key={cat.name} className="flex items-center gap-2 text-xs">
              <div className={cn('w-1.5 h-1.5 rounded-full', cat.covered ? 'bg-emerald-400' : 'bg-slate-600')} />
              <span className={cn(cat.covered ? 'text-slate-300' : 'text-faint')}>
                {cat.name.replace(/_/g, ' ')}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function OutcomesCard({
  fixSummary, readiness, memoryPatternCount, onMemoryClick, onCardClick,
}: {
  fixSummary: FixHistorySummary | null;
  readiness: ReadinessSummary | null;
  memoryPatternCount: number;
  onMemoryClick: () => void;
  onCardClick: () => void;
}) {
  return (
    <Card onClick={onCardClick} className="group">
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          {/* The one fix-outcome card on this page, with its window stated. */}
          <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider">Fix outcomes · last 7 days</h3>
          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-slate-400 transition-colors" />
        </div>

        {fixSummary && (
          <div className="text-sm text-slate-200">
            <span className="font-semibold">{fixSummary.total_actions}</span> fixes &middot;{' '}
            {/* `completed` means the write went through, not that it fixed anything. */}
            <span className="text-emerald-400">{fixSummary.completed} applied</span> &middot;{' '}
            <span className="text-amber-400">{fixSummary.rolled_back} rolled back</span>
          </div>
        )}

        {fixSummary && fixSummary.total_actions > 0 && <HeldFigure summary={fixSummary} />}

        {fixSummary && fixSummary.avg_resolution_ms > 0 && (
          <div className="text-xs text-slate-400">
            Avg resolution: <span className="text-slate-200">{(fixSummary.avg_resolution_ms / 60000).toFixed(1)} min</span>
          </div>
        )}

        {fixSummary && fixSummary.verification && (
          <div className="flex items-center gap-3 text-xs">
            <span className="text-emerald-400 font-medium">{fixSummary.verification.resolved} resolved</span>
            <span className="text-slate-600">&middot;</span>
            <span className="text-amber-400">{fixSummary.verification.still_failing} still failing</span>
            {(fixSummary.verification.recurred ?? 0) > 0 && (
              <>
                <span className="text-slate-600">&middot;</span>
                <span
                  className="text-amber-400 underline decoration-dotted underline-offset-2"
                  title="These fixes verified healthy, then the same condition returned within the recurrence window — counted against the success rate, not as successes."
                >
                  {fixSummary.verification.recurred} recurred
                </span>
              </>
            )}
            {(fixSummary.verification.unverifiable ?? 0) > 0 && (
              <>
                <span className="text-slate-600">&middot;</span>
                <span
                  className="text-slate-400 underline decoration-dotted underline-offset-2"
                  title="The health check ran but could not get a clear reading — these are not counted as successful fixes."
                >
                  {fixSummary.verification.unverifiable} unverifiable
                </span>
              </>
            )}
            {fixSummary.verification.pending > 0 && (
              <>
                <span className="text-slate-600">&middot;</span>
                <span className="text-slate-400">{fixSummary.verification.pending} pending</span>
              </>
            )}
          </div>
        )}

        {fixSummary && fixSummary.verification && fixSummary.total_actions > 0 && (
          <div className="text-xs text-slate-400">
            Resolution rate: <span className="text-slate-200 font-medium">
              {Math.round(fixSummary.verification.resolution_rate * 100)}%
            </span>
          </div>
        )}

        {/* Cost lives in Analytics › Cost Breakdown; it is not repeated here. */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-800">
          <button onClick={(e) => { e.stopPropagation(); onMemoryClick(); }} className="text-xs text-violet-400 hover:text-violet-300">
            <Brain className="w-3 h-3 inline mr-1" />{memoryPatternCount} patterns learned
          </button>
          {readiness && readiness.total_gates > 0 && (
            <span className="text-xs text-faint" title="The agent's installation checks, not the /readiness production gates">
              Install health: {readiness.passed}/{readiness.total_gates}
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}

/**
 * "Fixes that held": since pulse-agent#258 the summary's success figures count
 * fixes verification saw hold, so they are labelled that way, with applied,
 * held, not held and failed side by side. An older agent's figure means
 * "applied" and is labelled so.
 */
function HeldFigure({ summary }: { summary: FixHistorySummary }) {
  const go = useNavigateTab();
  const f = fixOutcomeFigures(summary);
  const open = (status?: 'completed' | 'failed') => (e: React.MouseEvent) => {
    e.stopPropagation();
    go(fixActivityLink(status), 'Activity');
  };
  const openVerified = (verification: 'held' | 'not_held') => (e: React.MouseEvent) => {
    e.stopPropagation();
    go(fixVerificationLink(verification), 'Activity');
  };
  return (
    <div className="space-y-1" data-testid="fix-held-figure">
      <div className="text-xs text-slate-400">
        {f.label}:{' '}
        <span className="text-slate-200 font-medium">{f.pct !== null ? `${f.pct}%` : '\u2014'}</span>{' '}
        <span className="text-faint">({f.basis})</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <button type="button" onClick={open('completed')} className="text-emerald-400 hover:underline" data-testid="fix-applied-link">
          {f.applied} applied
        </button>
        {f.held !== null && (
          <>
            <span className="text-slate-600">&middot;</span>
            <button type="button" onClick={openVerified('held')} className="text-emerald-300 hover:underline" title="Applied fixes that verification saw hold" data-testid="fix-held-link">{f.held} held</button>
          </>
        )}
        {f.notHeld !== null && f.notHeld > 0 && (
          <>
            <span className="text-slate-600">&middot;</span>
            <button type="button" onClick={openVerified('not_held')} className="text-amber-400 hover:underline" title="Applied, but the condition was still there or came back" data-testid="fix-not-held-link">{f.notHeld} did not hold</button>
          </>
        )}
        {f.failed > 0 && (
          <>
            <span className="text-slate-600">&middot;</span>
            <button type="button" onClick={open('failed')} className="text-red-400 hover:underline" data-testid="fix-failed-link">
              {f.failed} failed
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function DimensionBar({ label, score }: { label: string; score: number }) {
  const pct = Math.round(score * 100);
  return (
    <div className="flex items-center gap-2">
      <span className="text-[10px] text-faint w-20 truncate capitalize">{label.replace(/_/g, ' ')}</span>
      <div className="flex-1 h-1.5 bg-slate-800 rounded-full overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div
          className={cn('h-full rounded-full', pct >= 80 ? 'bg-emerald-500' : pct >= 60 ? 'bg-amber-500' : 'bg-red-500')}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] text-faint w-8 text-right">{pct}%</span>
    </div>
  );
}
