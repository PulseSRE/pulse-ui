/**
 * Roll an Argo CD Application back to a revision in its history, the way
 * `argocd app rollback` does: a sync operation pinned to that history entry's
 * revision and source.
 *
 * Automated sync would put Git HEAD straight back, so a rollback turns it off
 * and records the exact previous settings in an annotation; Resume restores
 * them. Both patches carry the resourceVersion they were read at.
 */
import type { ArgoApplication, ArgoSyncHistoryEntry } from './types';

export const PAUSED_ANNOTATION = 'pulse.openshift.io/paused-automated';

export function appPath(app: ArgoApplication): string {
  return `/apis/argoproj.io/v1alpha1/namespaces/${app.metadata.namespace}/applications/${app.metadata.name}`;
}

/** The entry deployed now: the newest history entry. */
export function currentEntry(app: ArgoApplication): ArgoSyncHistoryEntry | null {
  const h = app.status?.history ?? [];
  return h.length ? h.reduce((a, b) => (b.id > a.id ? b : a)) : null;
}

/** Why this app cannot be rolled back right now, or null. */
export function rollbackBlocked(app: ArgoApplication, entry: ArgoSyncHistoryEntry): string | null {
  if (currentEntry(app)?.id === entry.id) return 'This is the revision deployed now.';
  if (app.operation || app.status?.operationState?.phase === 'Running') return 'An operation is running on this application; wait for it to finish.';
  return null;
}

export function rollbackPatch(app: ArgoApplication, entry: ArgoSyncHistoryEntry): Record<string, unknown> {
  const automated = app.spec?.syncPolicy?.automated;
  const multi = (entry.sources?.length ?? 0) > 0;
  const sync = multi
    ? { revisions: entry.revisions ?? entry.sources!.map(() => entry.revision), sources: entry.sources }
    : { revision: entry.revision, ...(entry.source ? { source: entry.source } : {}) };
  return {
    metadata: {
      resourceVersion: app.metadata.resourceVersion,
      ...(automated ? { annotations: { [PAUSED_ANNOTATION]: JSON.stringify(automated) } } : {}),
    },
    ...(automated ? { spec: { syncPolicy: { automated: null } } } : {}),
    operation: { initiatedBy: { username: 'pulse-ui' }, info: [{ name: 'Reason', value: `Rollback to history ${entry.id}` }], sync },
  };
}

/** The automated-sync settings Pulse turned off, or null when Pulse did not pause it. */
export function pausedSettings(app: ArgoApplication): Record<string, unknown> | null {
  const raw = app.metadata.annotations?.[PAUSED_ANNOTATION];
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function resumePatch(app: ArgoApplication): Record<string, unknown> {
  const prev = pausedSettings(app) ?? {};
  return {
    metadata: { resourceVersion: app.metadata.resourceVersion, annotations: { [PAUSED_ANNOTATION]: null } },
    spec: { syncPolicy: { automated: prev } },
  };
}
