/**
 * What an autoscaling/v2 HorizontalPodAutoscaler is doing, read from its
 * spec and status: each metric's current value against its target, the
 * AbleToScale / ScalingActive / ScalingLimited conditions, and whether it is
 * pinned at its maximum while still wanting more.
 *
 * A metric with no current value says so ("not reported") rather than 0:
 * the autoscaler has not computed it, often because pods have no requests.
 */

interface Quantity { averageUtilization?: number; averageValue?: string; value?: string }
interface MetricSpec {
  type: string;
  resource?: { name: string; target?: Quantity & { type?: string } };
  containerResource?: { name: string; container: string; target?: Quantity & { type?: string } };
  pods?: { metric: { name: string }; target?: Quantity };
  object?: { metric: { name: string }; describedObject?: { kind?: string; name?: string }; target?: Quantity };
  external?: { metric: { name: string }; target?: Quantity };
}
interface MetricStatus {
  type: string;
  resource?: { name: string; current?: Quantity };
  containerResource?: { name: string; container: string; current?: Quantity };
  pods?: { metric: { name: string }; current?: Quantity };
  object?: { metric: { name: string }; current?: Quantity };
  external?: { metric: { name: string }; current?: Quantity };
}
export interface HpaLike {
  metadata: { name: string };
  spec?: { minReplicas?: number; maxReplicas?: number; metrics?: MetricSpec[]; scaleTargetRef?: { kind?: string; name?: string } };
  status?: {
    currentReplicas?: number;
    desiredReplicas?: number;
    currentMetrics?: MetricStatus[] | null;
    conditions?: Array<{ type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }>;
  };
}

export interface MetricRow {
  label: string;
  current: string | null;
  target: string;
  /** current / target, when both are numeric in the same unit. */
  ratio: number | null;
}

function key(m: { type: string } & Record<string, unknown>): string {
  const body = m[m.type.charAt(0).toLowerCase() + m.type.slice(1)] as { name?: string; container?: string; metric?: { name: string } } | undefined;
  return `${m.type}/${body?.name ?? body?.metric?.name ?? ''}/${body?.container ?? ''}`;
}

function fmt(q: Quantity | undefined): { text: string | null; num: number | null } {
  if (!q) return { text: null, num: null };
  if (q.averageUtilization !== undefined) return { text: `${q.averageUtilization}%`, num: q.averageUtilization };
  const v = q.averageValue ?? q.value;
  if (v === undefined) return { text: null, num: null };
  const n = Number(v);
  return { text: v, num: Number.isFinite(n) ? n : null };
}

export function hpaMetrics(hpa: HpaLike): MetricRow[] {
  const current = new Map((hpa.status?.currentMetrics ?? []).map((m) => [key(m as never), m]));
  return (hpa.spec?.metrics ?? []).map((m) => {
    let label = m.type;
    let target: Quantity | undefined;
    let cur: Quantity | undefined;
    const st = current.get(key(m as never));
    if (m.type === 'Resource' && m.resource) {
      label = `${m.resource.name}${m.resource.target?.averageUtilization !== undefined ? ' utilization' : ''}`;
      target = m.resource.target; cur = st?.resource?.current;
    } else if (m.type === 'ContainerResource' && m.containerResource) {
      label = `${m.containerResource.name} (${m.containerResource.container})`;
      target = m.containerResource.target; cur = st?.containerResource?.current;
    } else if (m.type === 'Pods' && m.pods) {
      label = `${m.pods.metric.name} per pod`; target = m.pods.target; cur = st?.pods?.current;
    } else if (m.type === 'Object' && m.object) {
      label = `${m.object.metric.name} on ${m.object.describedObject?.kind ?? 'object'} ${m.object.describedObject?.name ?? ''}`.trim();
      target = m.object.target; cur = st?.object?.current;
    } else if (m.type === 'External' && m.external) {
      label = `${m.external.metric.name} (external)`; target = m.external.target; cur = st?.external?.current;
    }
    const t = fmt(target);
    const c = fmt(cur);
    // Compare like with like: utilization to utilization, value to value.
    const sameUnit = (target?.averageUtilization !== undefined) === (cur?.averageUtilization !== undefined);
    return {
      label,
      current: c.text,
      target: t.text ?? '—',
      ratio: sameUnit && c.num !== null && t.num ? c.num / t.num : null,
    };
  });
}

export interface HpaHealth {
  current: number | null;
  desired: number | null;
  min: number;
  max: number;
  /** At the maximum and the autoscaler says it is limited (it wants more). */
  atMaxWantingMore: boolean;
  problems: Array<{ type: string; reason?: string; message?: string }>;
}

export function hpaHealth(hpa: HpaLike): HpaHealth {
  const conds = hpa.status?.conditions ?? [];
  const cond = (t: string) => conds.find((c) => c.type === t);
  const min = hpa.spec?.minReplicas ?? 1;
  const max = hpa.spec?.maxReplicas ?? min;
  const current = hpa.status?.currentReplicas ?? null;
  const limited = cond('ScalingLimited');
  const problems = [cond('AbleToScale'), cond('ScalingActive')]
    .filter((c): c is NonNullable<typeof c> => !!c && c.status === 'False')
    .map((c) => ({ type: c.type, reason: c.reason, message: c.message }));
  return {
    current,
    desired: hpa.status?.desiredReplicas ?? null,
    min,
    max,
    atMaxWantingMore: current !== null && current >= max && limited?.status === 'True' && /TooManyReplicas|max/i.test(`${limited.reason ?? ''}`),
    problems,
  };
}
