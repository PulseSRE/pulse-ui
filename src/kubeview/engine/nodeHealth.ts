/**
 * Sick-node evidence, computed from what the kubelet and API report:
 * the kubelet stats summary (`/api/v1/nodes/<n>/proxy/stats/summary`),
 * the pods on the node, and `kube_node_status_condition` from Prometheus.
 *
 * Nothing is estimated. Disk the summary cannot attribute (OS, journal,
 * anything outside a pod) is reported as "not attributed", not spread
 * across the other rows.
 */
import { selectorMatches } from './nodeActions';

type LabelSelector = Parameters<typeof selectorMatches>[0];

export interface FsStats { usedBytes?: number; capacityBytes?: number; availableBytes?: number }

export interface StatsSummary {
  node: {
    fs?: FsStats;
    runtime?: { imageFs?: FsStats; containerFs?: FsStats };
    memory?: { workingSetBytes?: number };
    cpu?: { usageNanoCores?: number };
  };
  pods?: Array<{
    podRef: { name: string; namespace: string; uid?: string };
    cpu?: { usageNanoCores?: number };
    memory?: { workingSetBytes?: number };
    containers?: Array<{ name: string; rootfs?: FsStats; logs?: FsStats }>;
    volume?: Array<{ name: string; usedBytes?: number }>;
    'ephemeral-storage'?: FsStats;
  }>;
}

export interface PodLike {
  metadata: { name: string; namespace?: string; uid?: string; labels?: Record<string, string>; ownerReferences?: Array<{ kind: string; name: string; controller?: boolean }> };
  spec?: {
    priority?: number;
    volumes?: Array<{ name: string; emptyDir?: { medium?: string; sizeLimit?: string } }>;
    containers?: Array<{ name: string; resources?: { limits?: Record<string, string> } }>;
  };
}

export interface Contributor { label: string; bytes: number }
export interface DiskRow { kind: 'images' | 'emptyDir' | 'logs' | 'layers' | 'unattributed'; label: string; bytes: number; biggest: Contributor[]; note?: string }

const key = (ns: string, name: string) => `${ns}/${name}`;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** emptyDir volumes on disk (not `medium: Memory`) per pod, from the pod specs. */
function diskEmptyDirs(pods: PodLike[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const p of pods) {
    const names = (p.spec?.volumes ?? []).filter((v) => v.emptyDir && v.emptyDir.medium !== 'Memory').map((v) => v.name);
    if (names.length) out.set(key(p.metadata.namespace ?? '', p.metadata.name), new Set(names));
  }
  return out;
}

function top(items: Contributor[], n = 2): Contributor[] {
  const sorted = items.filter((c) => c.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  if (sorted.length <= n + 1) return sorted;
  const rest = sorted.slice(n);
  return [...sorted.slice(0, n), { label: `${rest.length} others`, bytes: sum(rest.map((c) => c.bytes)) }];
}

/**
 * What fills the node's root filesystem. Images count toward it only when the
 * image filesystem is the same filesystem (same capacity); on a separate
 * image disk they are reported with a note and left out of the attribution.
 */
export function diskBreakdown(summary: StatsSummary, pods: PodLike[]): { used: number; capacity: number; rows: DiskRow[] } | null {
  const fs = summary.node.fs;
  if (!fs?.usedBytes || !fs.capacityBytes) return null;
  const empties = diskEmptyDirs(pods);
  const emptyDir: Contributor[] = [];
  const logs: Contributor[] = [];
  const layers: Contributor[] = [];
  for (const p of summary.pods ?? []) {
    const k = key(p.podRef.namespace, p.podRef.name);
    const dirs = empties.get(k);
    const ed = sum((p.volume ?? []).filter((v) => dirs?.has(v.name)).map((v) => v.usedBytes ?? 0));
    if (ed) emptyDir.push({ label: k, bytes: ed });
    const lg = sum((p.containers ?? []).map((c) => c.logs?.usedBytes ?? 0));
    if (lg) logs.push({ label: k, bytes: lg });
    const ly = sum((p.containers ?? []).map((c) => c.rootfs?.usedBytes ?? 0));
    if (ly) layers.push({ label: k, bytes: ly });
  }
  const imageFs = summary.node.runtime?.imageFs;
  const sameFs = !!imageFs?.capacityBytes && imageFs.capacityBytes === fs.capacityBytes;
  const images = imageFs?.usedBytes ?? 0;
  const rows: DiskRow[] = [];
  if (imageFs?.usedBytes !== undefined) {
    rows.push({ kind: 'images', label: 'Images', bytes: images, biggest: [], note: sameFs ? undefined : 'On a separate image filesystem; not counted in root disk use' });
  }
  const edTotal = sum(emptyDir.map((c) => c.bytes));
  const lgTotal = sum(logs.map((c) => c.bytes));
  const lyTotal = sum(layers.map((c) => c.bytes));
  rows.push({ kind: 'emptyDir', label: 'emptyDir', bytes: edTotal, biggest: top(emptyDir) });
  rows.push({ kind: 'logs', label: 'Container logs', bytes: lgTotal, biggest: top(logs, 1) });
  // Writable layers live on the image filesystem when that is separate.
  rows.push({ kind: 'layers', label: 'Writable layers', bytes: lyTotal, biggest: top(layers, 1) });
  const attributed = (sameFs ? images : 0) + edTotal + lgTotal + (sameFs ? lyTotal : 0);
  const rest = fs.usedBytes - attributed;
  if (rest > 0) {
    rows.push({ kind: 'unattributed', label: 'Not attributed', bytes: rest, biggest: [], note: 'OS, journal and files outside pods are not in the stats summary. Use Debug shell and run du to see them.' });
  }
  return { used: fs.usedBytes, capacity: fs.capacityBytes, rows };
}

export interface PodRow {
  namespace: string;
  name: string;
  uid?: string;
  ephemeral: number | null;
  emptyDir: number;
  memory: number | null;
  cpuMilli: number | null;
  /** Sum of the containers' ephemeral-storage limits, null when any container has none. */
  storageLimit: number | null;
}

export type PodSort = 'ephemeral' | 'memory' | 'cpu';

export function topPods(summary: StatsSummary, pods: PodLike[], sort: PodSort, n = 8, toBytes: (q: string) => number = Number): PodRow[] {
  const specs = new Map(pods.map((p) => [key(p.metadata.namespace ?? '', p.metadata.name), p]));
  const empties = diskEmptyDirs(pods);
  const rows = (summary.pods ?? []).map((p): PodRow => {
    const k = key(p.podRef.namespace, p.podRef.name);
    const spec = specs.get(k);
    const limits = (spec?.spec?.containers ?? []).map((c) => c.resources?.limits?.['ephemeral-storage']);
    const storageLimit = limits.length && limits.every((l) => !!l) ? sum(limits.map((l) => toBytes(l!))) : null;
    const dirs = empties.get(k);
    return {
      namespace: p.podRef.namespace,
      name: p.podRef.name,
      uid: p.podRef.uid ?? spec?.metadata.uid,
      ephemeral: p['ephemeral-storage']?.usedBytes ?? null,
      emptyDir: sum((p.volume ?? []).filter((v) => dirs?.has(v.name)).map((v) => v.usedBytes ?? 0)),
      memory: p.memory?.workingSetBytes ?? null,
      cpuMilli: p.cpu?.usageNanoCores !== undefined ? p.cpu.usageNanoCores / 1e6 : null,
      storageLimit: Number.isFinite(storageLimit as number) ? storageLimit : null,
    };
  });
  const val = (r: PodRow) => (sort === 'ephemeral' ? r.ephemeral : sort === 'memory' ? r.memory : r.cpuMilli) ?? -1;
  return rows.sort((a, b) => val(b) - val(a)).slice(0, n);
}

export interface NodeCondition { type: string; status: string; lastTransitionTime?: string; reason?: string; message?: string }

/** The node's problem in one line: pressure conditions that are True, or NotReady. */
export function nodeHeadline(conditions: NodeCondition[]): { text: string; since?: string; bad: boolean } {
  const pressure = conditions.filter((c) => c.type !== 'Ready' && c.status === 'True');
  const ready = conditions.find((c) => c.type === 'Ready');
  if (ready && ready.status !== 'True') return { text: ready.status === 'Unknown' ? 'Not reporting (Ready Unknown)' : 'NotReady', since: ready.lastTransitionTime, bad: true };
  if (pressure.length) {
    const first = [...pressure].sort((a, b) => (a.lastTransitionTime ?? '').localeCompare(b.lastTransitionTime ?? ''))[0];
    return { text: pressure.map((c) => c.type).join(', '), since: first.lastTransitionTime, bad: true };
  }
  return { text: 'Ready', since: ready?.lastTransitionTime, bad: false };
}

export interface Band { from: number; to: number }

/**
 * Intervals in which each condition was True, from a `kube_node_status_condition{status="true"}`
 * range query (value 1 = true). A gap in samples longer than two steps ends a band.
 */
export function conditionBands(series: Array<{ metric: Record<string, string>; values: Array<[number, string]> }>, step: number): Record<string, Band[]> {
  const out: Record<string, Band[]> = {};
  for (const s of series) {
    const cond = s.metric.condition;
    if (!cond) continue;
    const bands: Band[] = out[cond] ?? [];
    let open: Band | null = null;
    let lastT = -Infinity;
    for (const [t, v] of s.values) {
      const on = Number(v) >= 1;
      if (open && (!on || t - lastT > 2 * step)) { bands.push(open); open = null; }
      if (on) open = open ? { from: open.from, to: t } : { from: t, to: t };
      lastT = t;
    }
    if (open) bands.push(open);
    out[cond] = bands;
  }
  return out;
}

export interface EvictionPlan {
  recreatedBy: string | null;
  emptyDirBytes: number;
  pdbs: string[];
}

export interface PdbLike { metadata: { name: string }; spec?: { selector?: LabelSelector } }

/** What evicting this pod does: who recreates it, what scratch data is lost, which PDBs apply. */
export function evictionPlan(pod: PodLike, emptyDirBytes: number, pdbs: PdbLike[]): EvictionPlan {
  const owner = pod.metadata.ownerReferences?.find((o) => o.controller) ?? pod.metadata.ownerReferences?.[0];
  return {
    recreatedBy: owner && owner.kind !== 'Node' ? `${owner.kind} ${owner.name}` : null,
    emptyDirBytes,
    pdbs: pdbs.filter((p) => selectorMatches(p.spec?.selector, pod.metadata.labels ?? {})).map((p) => p.metadata.name),
  };
}

/** Node log path: OpenShift's journal filter first, the upstream NodeLogQuery API second. */
export function nodeLogPaths(node: string, unit: string, minutes: number, now: number = Date.now()): string[] {
  const n = encodeURIComponent(node);
  const u = encodeURIComponent(unit);
  const since = new Date(now - minutes * 60_000).toISOString();
  return [
    `/api/v1/nodes/${n}/proxy/logs/journal?unit=${u}&since=-${minutes}m`,
    `/api/v1/nodes/${n}/proxy/logs/?query=${u}&sinceTime=${encodeURIComponent(since)}`,
  ];
}

/** A directory listing (the kubelet ignored the filter) is not a log. */
export function looksLikeListing(text: string): boolean {
  return /^\s*<pre>/i.test(text) || /<a href=/i.test(text.slice(0, 500));
}
