/**
 * Objects stuck deleting: a deletionTimestamp older than a few minutes, and
 * in plain words what is holding each one — read from its finalizers and
 * the cluster, not guessed.
 *
 * Secrets are not listed: a Secret list returns secret data, which the UI
 * never reads.
 */
import type { K8sResource } from './renderers';

export interface StuckKind { kind: string; apiPath: string; gvr: string; namespaced: boolean }

export const STUCK_KINDS: StuckKind[] = [
  { kind: 'Namespace', apiPath: '/api/v1/namespaces', gvr: 'v1~namespaces', namespaced: false },
  { kind: 'Pod', apiPath: '/api/v1/pods', gvr: 'v1~pods', namespaced: true },
  { kind: 'PersistentVolumeClaim', apiPath: '/api/v1/persistentvolumeclaims', gvr: 'v1~persistentvolumeclaims', namespaced: true },
  { kind: 'PersistentVolume', apiPath: '/api/v1/persistentvolumes', gvr: 'v1~persistentvolumes', namespaced: false },
  { kind: 'Deployment', apiPath: '/apis/apps/v1/deployments', gvr: 'apps~v1~deployments', namespaced: true },
  { kind: 'StatefulSet', apiPath: '/apis/apps/v1/statefulsets', gvr: 'apps~v1~statefulsets', namespaced: true },
  { kind: 'DaemonSet', apiPath: '/apis/apps/v1/daemonsets', gvr: 'apps~v1~daemonsets', namespaced: true },
  { kind: 'ReplicaSet', apiPath: '/apis/apps/v1/replicasets', gvr: 'apps~v1~replicasets', namespaced: true },
  { kind: 'Job', apiPath: '/apis/batch/v1/jobs', gvr: 'batch~v1~jobs', namespaced: true },
  { kind: 'Service', apiPath: '/api/v1/services', gvr: 'v1~services', namespaced: true },
  { kind: 'ConfigMap', apiPath: '/api/v1/configmaps', gvr: 'v1~configmaps', namespaced: true },
];

/** How long past its deletion an object must be to count as stuck. */
export const STUCK_AFTER_MS = 5 * 60_000;

export interface StuckRow {
  kind: string;
  gvr: string;
  namespace?: string;
  name: string;
  since: number;
  finalizers: string[];
  why: string;
}

interface Ctx { pods: K8sResource[]; nodes: K8sResource[] }

type Meta = K8sResource['metadata'] & { finalizers?: string[]; deletionGracePeriodSeconds?: number };
const meta = (o: K8sResource): Meta => o.metadata as Meta;

const NS_CONDITIONS = ['NamespaceDeletionContentFailure', 'NamespaceDeletionGroupVersionParsingFailure', 'NamespaceDeletionDiscoveryFailure', 'NamespaceFinalizersRemaining', 'NamespaceContentRemaining'];

function nodeReady(nodes: K8sResource[], name: string | undefined): boolean | null {
  const n = nodes.find((x) => x.metadata.name === name);
  if (!n) return null;
  const ready = ((n.status as { conditions?: Array<{ type: string; status: string }> } | undefined)?.conditions ?? []).find((c) => c.type === 'Ready');
  return ready?.status === 'True';
}

function podsUsingClaim(pods: K8sResource[], ns: string | undefined, claim: string): string[] {
  return pods.filter((p) => p.metadata.namespace === ns
    && ((p.spec as { volumes?: Array<{ persistentVolumeClaim?: { claimName?: string } }> } | undefined)?.volumes ?? [])
      .some((v) => v.persistentVolumeClaim?.claimName === claim))
    .map((p) => p.metadata.name);
}

/** In plain words, what is holding this object. */
export function explainStuck(kind: string, obj: K8sResource, ctx: Ctx, now: number): string {
  const finalizers = meta(obj).finalizers ?? [];
  const reasons: string[] = [];
  for (const f of finalizers) {
    if (f === 'kubernetes.io/pvc-protection') {
      const users = podsUsingClaim(ctx.pods, obj.metadata.namespace, obj.metadata.name);
      reasons.push(users.length
        ? `Still mounted by pod${users.length === 1 ? '' : 's'} ${users.join(', ')}; it is released when ${users.length === 1 ? 'that pod is' : 'those pods are'} gone.`
        : 'PVC protection: waiting for the controller to see that no pod uses it.');
    } else if (f === 'kubernetes.io/pv-protection') {
      const ref = (obj.spec as { claimRef?: { namespace?: string; name?: string } } | undefined)?.claimRef;
      const phase = (obj.status as { phase?: string } | undefined)?.phase;
      reasons.push(phase === 'Bound' && ref ? `Still bound to claim ${ref.namespace}/${ref.name}.` : 'PV protection: waiting for the controller to release it.');
    } else if (f === 'foregroundDeletion') {
      reasons.push('Foreground deletion: waiting for the objects it owns to be deleted first.');
    } else if (f === 'orphan') {
      reasons.push('Orphan deletion: waiting for its dependents to be detached.');
    } else if (f !== 'kubernetes') {
      const domain = f.includes('/') ? f.split('/')[0] : null;
      reasons.push(`Finalizer ${f}: the controller that added it${domain ? ` (${domain})` : ''} must finish its cleanup and remove it. If that controller is gone, nothing will.`);
    }
  }
  if (kind === 'Namespace') {
    const conds = ((obj.status as { conditions?: Array<{ type: string; status: string; message?: string }> } | undefined)?.conditions ?? [])
      .filter((c) => NS_CONDITIONS.includes(c.type) && c.status === 'True');
    for (const c of conds) reasons.push(`${c.type}: ${c.message ?? ''}`.trim());
    if (!conds.length && !reasons.length) reasons.push('Waiting for the namespace controller to delete everything in it.');
  }
  if (kind === 'Pod' && !reasons.length) {
    const node = (obj.spec as { nodeName?: string } | undefined)?.nodeName;
    const ready = nodeReady(ctx.nodes, node);
    const grace = meta(obj).deletionGracePeriodSeconds ?? 30;
    const pastGrace = now - Date.parse(obj.metadata.deletionTimestamp ?? '') > grace * 1000;
    if (node && ready === false) reasons.push(`Its node ${node} is not reporting, so the kubelet cannot confirm the pod stopped.`);
    else if (pastGrace) reasons.push(`Past its ${grace}s grace period; the kubelet${node ? ` on ${node}` : ''} has not confirmed it stopped.`);
  }
  return reasons.join(' ') || 'No finalizer is left; the API server should remove it shortly.';
}

/** Objects deleting for longer than `after`, oldest first. */
export function stuckObjects(lists: Array<{ kind: StuckKind; items: K8sResource[] }>, ctx: Ctx, now: number = Date.now(), after = STUCK_AFTER_MS): StuckRow[] {
  const rows: StuckRow[] = [];
  for (const { kind, items } of lists) {
    for (const o of items) {
      const ts = o.metadata.deletionTimestamp;
      if (!ts) continue;
      const since = Date.parse(ts);
      if (!Number.isFinite(since) || now - since < after) continue;
      rows.push({
        kind: kind.kind,
        gvr: kind.gvr,
        namespace: kind.namespaced ? o.metadata.namespace : undefined,
        name: o.metadata.name,
        since,
        finalizers: [...(meta(o).finalizers ?? []), ...(kind.kind === 'Namespace' ? ((o.spec as { finalizers?: string[] } | undefined)?.finalizers ?? []) : [])],
        why: explainStuck(kind.kind, o, ctx, now),
      });
    }
  }
  return rows.sort((a, b) => a.since - b.since);
}
