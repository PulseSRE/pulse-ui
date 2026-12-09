/**
 * Right-sizing: per container of each Deployment, StatefulSet and DaemonSet,
 * what it asks for against what it used (7-day p95 from Prometheus), a
 * verdict, and a request that fits — p95 plus 15%, in tidy steps.
 *
 * Usage is per pod; pods are mapped to their workload through owner
 * references (Pod → ReplicaSet → Deployment, or Pod → StatefulSet/DaemonSet),
 * never by guessing from names. A workload younger than a day has too little
 * history to judge and is reported as such. Only the request is proposed;
 * a memory limit is raised only when p95 comes within 25% of it.
 */
import type { K8sResource } from './renderers';
import { JSON_PATCH, apiPathOf, type WriteRequest } from './workloadActions';

const Mi = 1024 * 1024;
const Gi = 1024 * Mi;
export const HEADROOM = 1.15;
const MIN_CPU_M = 10;
const MIN_MEM = 32 * Mi;
const DAY = 86_400_000;

export interface UsageSample { namespace: string; pod: string; container: string; value: number }

export interface Owned { kind: string; name: string; namespace: string }

/** Pod "ns/name" → the workload that owns it, from owner references. */
export function podOwners(pods: K8sResource[], replicaSets: K8sResource[]): Map<string, Owned> {
  const rsOwner = new Map<string, Owned>();
  for (const rs of replicaSets) {
    const o = rs.metadata.ownerReferences?.find((r) => r.controller && r.kind === 'Deployment');
    if (o) rsOwner.set(`${rs.metadata.namespace}/${rs.metadata.name}`, { kind: 'Deployment', name: o.name, namespace: rs.metadata.namespace ?? '' });
  }
  const out = new Map<string, Owned>();
  for (const p of pods) {
    const ns = p.metadata.namespace ?? '';
    const o = p.metadata.ownerReferences?.find((r) => r.controller);
    if (!o) continue;
    if (o.kind === 'ReplicaSet') {
      const d = rsOwner.get(`${ns}/${o.name}`);
      if (d) out.set(`${ns}/${p.metadata.name}`, d);
    } else if (o.kind === 'StatefulSet' || o.kind === 'DaemonSet') {
      out.set(`${ns}/${p.metadata.name}`, { kind: o.kind, name: o.name, namespace: ns });
    }
  }
  return out;
}

/** Highest per-pod value for each workload container: "Kind/ns/name/container" → value. */
export function usageByWorkload(samples: UsageSample[], owners: Map<string, Owned>): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of samples) {
    const o = owners.get(`${s.namespace}/${s.pod}`);
    if (!o || !Number.isFinite(s.value)) continue;
    const k = `${o.kind}/${o.namespace}/${o.name}/${s.container}`;
    out.set(k, Math.max(out.get(k) ?? 0, s.value));
  }
  return out;
}

export function parseCpuMillis(q: string | undefined): number | null {
  if (!q) return null;
  const v = q.trim();
  if (v.endsWith('m')) return Number(v.slice(0, -1));
  const n = Number(v);
  return Number.isFinite(n) ? n * 1000 : null;
}

const MEM_UNITS: Record<string, number> = { Ki: 1024, Mi, Gi, Ti: 1024 * Gi, K: 1e3, M: 1e6, G: 1e9, T: 1e12, k: 1e3 };
export function parseMemBytes(q: string | undefined): number | null {
  if (!q) return null;
  const m = q.trim().match(/^(\d+(?:\.\d+)?)([KMGT]i?|k)?$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? MEM_UNITS[m[2]] : 1);
}

/** CPU request: p95 × 1.15, rounded up to 10m (25m above 1 core), at least 10m. */
export function cpuRequestFor(p95Cores: number): number {
  const m = p95Cores * 1000 * HEADROOM;
  const step = m > 1000 ? 25 : 10;
  return Math.max(MIN_CPU_M, Math.ceil(m / step) * step);
}

/** Memory request: p95 × 1.15, rounded up to 16Mi (64Mi above 1Gi), at least 32Mi. */
export function memRequestFor(p95Bytes: number): number {
  const b = p95Bytes * HEADROOM;
  const step = b > Gi ? 64 * Mi : 16 * Mi;
  return Math.max(MIN_MEM, Math.ceil(b / step) * step);
}

export function cpuQuantity(m: number): string {
  return m % 1000 === 0 ? String(m / 1000) : `${m}m`;
}
export function memQuantity(b: number): string {
  return b >= Gi && b % Gi === 0 ? `${b / Gi}Gi` : `${Math.round(b / Mi)}Mi`;
}

export type Verdict = 'over' | 'under' | 'unset' | 'ok' | 'too_new' | 'no_data';

export interface ResourceCheck {
  /** Current request, null when none is set. */
  current: number | null;
  p95: number | null;
  proposed: number | null;
  verdict: Verdict;
}

export interface RightSizeRow {
  kind: string;
  namespace: string;
  name: string;
  container: string;
  index: number;
  replicas: number;
  cpu: ResourceCheck; // millicores
  memory: ResourceCheck; // bytes
  memoryLimit: { current: number | null; proposed: number | null };
  /** Requests freed across replicas if applied (negative = more requested). */
  savings: { cpuMillis: number; memBytes: number };
  verdict: Verdict;
}

// "Over" needs a real gap, not 20m vs 10m: twice what it needs and at least this much more.
const OVER_MIN_CPU = 100;
const OVER_MIN_MEM = 128 * Mi;

function check(current: number | null, p95: number | null, proposed: number | null, overMin: number): ResourceCheck {
  if (p95 === null || proposed === null) return { current, p95, proposed: null, verdict: 'no_data' };
  if (current === null) return { current, p95, proposed, verdict: 'unset' };
  if (current < p95) return { current, p95, proposed, verdict: 'under' };
  if (current > proposed * 2 && current - proposed >= overMin) return { current, p95, proposed, verdict: 'over' };
  return { current, p95, proposed, verdict: 'ok' };
}

const RANK: Verdict[] = ['under', 'unset', 'over', 'ok', 'no_data', 'too_new'];

interface Container { name: string; resources?: { requests?: Record<string, string>; limits?: Record<string, string> } }

function replicasOf(w: K8sResource): number {
  if (w.kind === 'DaemonSet') return (w.status as { desiredNumberScheduled?: number } | undefined)?.desiredNumberScheduled ?? 0;
  return (w.spec as { replicas?: number } | undefined)?.replicas ?? 1;
}

export function rightSize(
  workloads: K8sResource[],
  cpuP95: Map<string, number>,
  memP95: Map<string, number>,
  now: number = Date.now(),
): RightSizeRow[] {
  const rows: RightSizeRow[] = [];
  for (const w of workloads) {
    const ns = w.metadata.namespace ?? '';
    const containers = ((w.spec as { template?: { spec?: { containers?: Container[] } } } | undefined)?.template?.spec?.containers) ?? [];
    const young = now - Date.parse(w.metadata.creationTimestamp ?? '') < DAY;
    const replicas = replicasOf(w);
    containers.forEach((c, index) => {
      const k = `${w.kind}/${ns}/${w.metadata.name}/${c.name}`;
      const cpuReq = parseCpuMillis(c.resources?.requests?.cpu);
      const memReq = parseMemBytes(c.resources?.requests?.memory);
      const memLim = parseMemBytes(c.resources?.limits?.memory);
      const pc = cpuP95.get(k);
      const pm = memP95.get(k);
      const cpu = check(cpuReq, pc ?? null, pc !== undefined ? cpuRequestFor(pc) : null, OVER_MIN_CPU);
      const memory = check(memReq, pm ?? null, pm !== undefined ? memRequestFor(pm) : null, OVER_MIN_MEM);
      // A memory request above the limit is invalid: raise the limit with it,
      // and raise it anyway when p95 comes within 25% of it.
      let limProposed: number | null = null;
      if (memLim !== null && pm !== undefined) {
        const needed = Math.max(memory.proposed ?? 0, Math.ceil((pm * 1.25) / (64 * Mi)) * 64 * Mi);
        if (needed > memLim) limProposed = needed;
      }
      const verdict: Verdict = young ? 'too_new'
        : [cpu.verdict, memory.verdict].sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0];
      const freed = (cur: number | null, prop: number | null) => (cur !== null && prop !== null ? (cur - prop) * replicas : 0);
      rows.push({
        kind: w.kind, namespace: ns, name: w.metadata.name, container: c.name, index, replicas,
        cpu, memory,
        memoryLimit: { current: memLim, proposed: limProposed },
        savings: { cpuMillis: young ? 0 : freed(cpu.current, cpu.proposed), memBytes: young ? 0 : freed(memory.current, memory.proposed) },
        verdict,
      });
    });
  }
  return rows.sort((a, b) => RANK.indexOf(a.verdict) - RANK.indexOf(b.verdict)
    || (b.savings.memBytes / Gi + b.savings.cpuMillis / 1000) - (a.savings.memBytes / Gi + a.savings.cpuMillis / 1000));
}

/**
 * The JSON Patch that sets the proposed requests (and limit, when raised) on
 * one container, guarded by resourceVersion and the container name.
 */
export function rightSizePatch(workload: K8sResource, row: RightSizeRow, dryRun = false): WriteRequest {
  const containers = ((workload.spec as { template?: { spec?: { containers?: Container[] } } } | undefined)?.template?.spec?.containers) ?? [];
  const c = containers[row.index];
  if (!c || c.name !== row.container) throw new Error(`Container ${row.container} moved or is gone; reload`);
  const base = `/spec/template/spec/containers/${row.index}`;
  const ops: Array<Record<string, unknown>> = [];
  if (workload.metadata.resourceVersion) ops.push({ op: 'test', path: '/metadata/resourceVersion', value: workload.metadata.resourceVersion });
  ops.push({ op: 'test', path: `${base}/name`, value: c.name });
  const requests: Record<string, string> = { ...(c.resources?.requests ?? {}) };
  if (row.cpu.proposed !== null) requests.cpu = cpuQuantity(row.cpu.proposed);
  if (row.memory.proposed !== null) requests.memory = memQuantity(row.memory.proposed);
  const limits: Record<string, string> = { ...(c.resources?.limits ?? {}) };
  if (row.memoryLimit.proposed !== null) limits.memory = memQuantity(row.memoryLimit.proposed);
  // A CPU limit below the new request is invalid; lift it to the request.
  const cpuLim = parseCpuMillis(limits.cpu);
  if (cpuLim !== null && row.cpu.proposed !== null && cpuLim < row.cpu.proposed) limits.cpu = cpuQuantity(row.cpu.proposed);
  const resources: Record<string, unknown> = { requests };
  if (Object.keys(limits).length) resources.limits = limits;
  ops.push({ op: c.resources ? 'replace' : 'add', path: `${base}/resources`, value: { ...(c.resources ?? {}), ...resources } });
  return { method: 'PATCH', path: `${apiPathOf(workload)}${dryRun ? '?dryRun=All' : ''}`, patchType: JSON_PATCH, body: ops };
}
