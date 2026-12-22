import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { K8sResource } from '../../engine/renderers';
import type { Pod } from '../../engine/types';
import { getPodStatus } from '../../engine/renderers/statusUtils';
import { podStatusLabel } from '../../engine/enhancers/pods';
import { podPhaseClasses, podPhaseTone } from '../../engine/statusColors';
import { formatAge } from '../../engine/format';

function toneInput(pod: K8sResource) {
  const s = getPodStatus(pod);
  const waiting = s.containerStatuses.find((c) => c.state === 'waiting' && c.reason)?.reason;
  return [s.phase, { reason: s.reason ?? waiting, ready: s.ready }] as const;
}

/**
 * How many of a workload's pods are healthy, in words. A crashlooping pod's
 * phase is Running, so counting phases reported it as running.
 */
export function podHealthCounts(pods: K8sResource[]): Array<{ label: string; count: number; className: string }> {
  const counts = { running: 0, starting: 0, 'not ready': 0, failing: 0 };
  for (const pod of pods) {
    const tone = podPhaseTone(...toneInput(pod));
    if (tone === 'danger') counts.failing++;
    else if (tone === 'progress') counts.starting++;
    else if (tone === 'success') { if (getPodStatus(pod).phase === 'Running') counts.running++; }
    else counts['not ready']++;
  }
  const classes = { running: 'text-green-400', starting: 'text-blue-400', 'not ready': 'text-amber-400', failing: 'text-red-400' };
  return (Object.keys(counts) as Array<keyof typeof counts>)
    .filter((k) => counts[k] > 0)
    .map((k) => ({ label: k, count: counts[k], className: classes[k] }));
}

/** One pod under its workload: name, node, and the status the Pods list shows. */
export function PodRow({ pod, onOpen }: { pod: K8sResource; onOpen: () => void }) {
  const status = getPodStatus(pod);
  const { text, detail } = podStatusLabel(pod);
  const tone = podPhaseClasses(...toneInput(pod));
  const total = (pod as Pod).status?.containerStatuses?.length || 1;
  const ready = (pod as Pod).status?.containerStatuses?.filter((c) => c.ready).length ?? 0;
  const node = (pod as Pod).spec?.nodeName;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col gap-1 px-4 py-2.5 text-left transition-colors hover:bg-slate-800/50 sm:flex-row sm:items-center sm:gap-3"
    >
      <span className="flex min-w-0 flex-1 items-center gap-3">
        <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', tone.solid)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-slate-200" title={pod.metadata.name}>{pod.metadata.name}</span>
          {node && <span className="block truncate text-xs text-faint">{node}</span>}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-xs sm:shrink-0 sm:pl-0">
        {status.restartCount > 0 && <span className="text-faint">{status.restartCount} restarts</span>}
        <span className="text-faint">{formatAge(pod.metadata.creationTimestamp)}</span>
        <span className={cn('font-mono', ready === total ? 'text-green-400' : 'text-amber-400')}>{ready}/{total}</span>
        <span className={cn('rounded-sm px-1.5 py-0.5', tone.bg, tone.text)} title={detail}>{text}</span>
        <ArrowRight aria-hidden="true" className="hidden h-3 w-3 text-slate-600 sm:block" />
      </span>
    </button>
  );
}
