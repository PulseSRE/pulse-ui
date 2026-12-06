/**
 * PVC usage maths and the write requests behind Snapshot and Restore.
 *
 * Growth is a least-squares line over the last 7 days of
 * kubelet_volume_stats_used_bytes. With fewer than a day of samples, or a
 * flat or shrinking line, there is no projection: "unknown" is said rather
 * than a guess. Pure, so it is tested directly.
 */
import type { WriteRequest } from './workloadActions';

export interface Sample { t: number; v: number } // t in unix seconds, v in bytes

export interface Growth {
  /** Bytes per day over the fit window; null when it cannot be measured. */
  perDay: number | null;
  /** Unix seconds when used reaches capacity at that rate; null when not growing or unknown. */
  fullAt: number | null;
  /** Why there is no projection, when there is none. */
  why: string | null;
}

const DAY = 86_400;

export function fitGrowth(samples: Sample[], capacity: number, now: number, windowDays = 7): Growth {
  const from = now - windowDays * DAY;
  const pts = samples.filter((s) => s.t >= from && Number.isFinite(s.v));
  if (pts.length < 2 || pts[pts.length - 1].t - pts[0].t < DAY) {
    return { perDay: null, fullAt: null, why: 'Less than a day of usage samples, so growth is not measured yet.' };
  }
  const n = pts.length;
  const mt = pts.reduce((a, p) => a + p.t, 0) / n;
  const mv = pts.reduce((a, p) => a + p.v, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.v - mv); den += (p.t - mt) ** 2; }
  const slope = den === 0 ? 0 : num / den; // bytes per second
  const perDay = slope * DAY;
  if (!(slope > 0)) return { perDay, fullAt: null, why: 'Usage is not growing over the last 7 days.' };
  if (!(capacity > 0)) return { perDay, fullAt: null, why: 'Capacity is unknown.' };
  const last = pts[pts.length - 1];
  const fullAt = last.t + Math.max(0, capacity - last.v) / slope;
  return { perDay, fullAt, why: null };
}

const GI = 1024 ** 3;

/**
 * A size that lasts about `days` at the measured rate: doubled at least, and
 * rounded up to a whole 10Gi (or Gi below 10Gi). Null when growth is unknown.
 */
export function suggestSize(capacity: number, used: number, perDay: number | null, days = 30): number | null {
  if (perDay === null || !(perDay > 0) || !(capacity > 0)) return null;
  const want = Math.max(capacity * 2, used + perDay * days);
  const step = want >= 10 * GI ? 10 * GI : GI;
  return Math.ceil(want / step) * step;
}

/** Days the given size lasts at this rate from `used`. */
export function daysAt(size: number, used: number, perDay: number | null): number | null {
  if (perDay === null || !(perDay > 0)) return null;
  return Math.max(0, (size - used) / perDay);
}

/** A whole-Gi quantity string, e.g. 100Gi. */
export function giQuantity(bytes: number): string {
  return `${Math.round(bytes / GI)}Gi`;
}

export interface SnapshotClassLike {
  metadata: { name: string; annotations?: Record<string, string> };
  driver?: string;
}

/** The snapshot class for a CSI driver: its default, else the only one, else none. */
export function snapshotClassFor(classes: SnapshotClassLike[], driver: string | undefined): { name: string | null; why: string | null } {
  if (!driver) return { name: null, why: 'The volume is not a CSI volume, so it cannot be snapshotted here.' };
  const mine = classes.filter((c) => c.driver === driver);
  if (mine.length === 0) return { name: null, why: `No VolumeSnapshotClass exists for driver ${driver}.` };
  const def = mine.find((c) => c.metadata.annotations?.['snapshot.storage.kubernetes.io/is-default-class'] === 'true');
  if (def) return { name: def.metadata.name, why: null };
  if (mine.length === 1) return { name: mine[0].metadata.name, why: null };
  return { name: null, why: `${mine.length} VolumeSnapshotClasses match driver ${driver} and none is marked default.` };
}

export function snapshotRequest(ns: string, pvcName: string, snapshotName: string, className: string, dryRun = false): WriteRequest {
  return {
    method: 'POST',
    path: `/apis/snapshot.storage.k8s.io/v1/namespaces/${ns}/volumesnapshots${dryRun ? '?dryRun=All' : ''}`,
    body: {
      apiVersion: 'snapshot.storage.k8s.io/v1',
      kind: 'VolumeSnapshot',
      metadata: { name: snapshotName, namespace: ns },
      spec: { volumeSnapshotClassName: className, source: { persistentVolumeClaimName: pvcName } },
    },
  };
}

export function restoreRequest(
  ns: string,
  snapshotName: string,
  newName: string,
  size: string,
  storageClassName: string | undefined,
  accessModes: string[] | undefined,
  dryRun = false,
): WriteRequest {
  return {
    method: 'POST',
    path: `/api/v1/namespaces/${ns}/persistentvolumeclaims${dryRun ? '?dryRun=All' : ''}`,
    body: {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: { name: newName, namespace: ns },
      spec: {
        ...(storageClassName ? { storageClassName } : {}),
        accessModes: accessModes && accessModes.length ? accessModes : ['ReadWriteOnce'],
        resources: { requests: { storage: size } },
        dataSource: { apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: snapshotName },
      },
    },
  };
}
