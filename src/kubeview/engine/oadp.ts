/**
 * App backup and restore with OADP (Velero): find where OADP runs, whether a
 * backup location is usable, and build Backup and Restore objects.
 *
 * Backups and Restores live in the OADP namespace (the one with the
 * DataProtectionApplication). A restore can go back into the same namespace
 * (objects that already exist are skipped, not overwritten — Velero's
 * default) or into a new namespace through namespaceMapping.
 */
import type { K8sResource } from './renderers';

export const VELERO = 'velero.io/v1';
export const DPA_PATH = '/apis/oadp.openshift.io/v1alpha1/dataprotectionapplications';

export interface Bsl { name: string; phase: string; isDefault: boolean; provider?: string; bucket?: string; message?: string }

export function bslsOf(items: K8sResource[]): Bsl[] {
  return items.map((b) => {
    const spec = (b.spec ?? {}) as { default?: boolean; provider?: string; objectStorage?: { bucket?: string } };
    const status = (b.status ?? {}) as { phase?: string; message?: string };
    return { name: b.metadata.name, phase: status.phase ?? 'Unknown', isDefault: !!spec.default, provider: spec.provider, bucket: spec.objectStorage?.bucket, message: status.message };
  });
}

/** The location a new backup should use: the default one if it is Available, else the first Available. */
export function pickBsl(bsls: Bsl[]): Bsl | null {
  const ok = bsls.filter((b) => b.phase === 'Available');
  return ok.find((b) => b.isDefault) ?? ok[0] ?? null;
}

export type VolumeMode = 'snapshot' | 'filesystem' | 'skip';
const DNS1123 = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const DURATION = /^(\d+h)?(\d+m)?(\d+s)?$/;

export function parseNamespaces(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

export function validateBackup(name: string, namespaces: string[], ttl: string): string | null {
  if (!DNS1123.test(name) || name.length > 63) return 'Backup name: lowercase letters, digits and -';
  if (namespaces.length === 0) return 'Name at least one namespace';
  const bad = namespaces.find((n) => !DNS1123.test(n));
  if (bad) return `${bad} is not a namespace name`;
  if (!ttl || !DURATION.test(ttl) || ttl === '') return 'Keep for: a duration such as 720h';
  return null;
}

export function backupObject(oadpNs: string, name: string, namespaces: string[], bsl: string, ttl: string, volumes: VolumeMode): Record<string, unknown> {
  return {
    apiVersion: VELERO, kind: 'Backup',
    metadata: { name, namespace: oadpNs, labels: { 'app.kubernetes.io/managed-by': 'openshiftpulse' } },
    spec: {
      includedNamespaces: namespaces,
      storageLocation: bsl,
      ttl,
      snapshotVolumes: volumes === 'snapshot',
      defaultVolumesToFsBackup: volumes === 'filesystem',
    },
  };
}

export interface BackupRow {
  name: string;
  created?: string;
  namespaces: string[];
  phase: string;
  started?: string;
  completed?: string;
  expires?: string;
  items: { done: number; total: number } | null;
  errors: number;
  warnings: number;
  failure?: string;
  location?: string;
}

export function backupRows(items: K8sResource[]): BackupRow[] {
  return items.map((b) => {
    const spec = (b.spec ?? {}) as { includedNamespaces?: string[]; storageLocation?: string };
    const st = (b.status ?? {}) as { phase?: string; startTimestamp?: string; completionTimestamp?: string; expiration?: string; progress?: { itemsBackedUp?: number; totalItems?: number }; errors?: number; warnings?: number; failureReason?: string };
    return {
      name: b.metadata.name,
      created: b.metadata.creationTimestamp,
      namespaces: spec.includedNamespaces ?? ['*'],
      phase: st.phase ?? 'New',
      started: st.startTimestamp,
      completed: st.completionTimestamp,
      expires: st.expiration,
      items: st.progress?.totalItems !== undefined ? { done: st.progress.itemsBackedUp ?? 0, total: st.progress.totalItems } : null,
      errors: st.errors ?? 0,
      warnings: st.warnings ?? 0,
      failure: st.failureReason,
      location: spec.storageLocation,
    };
  }).sort((a, b) => (b.created ?? b.started ?? '').localeCompare(a.created ?? a.started ?? ''));
}

/** A backup that can be restored from: finished, even if some items warned. */
export function restorable(b: BackupRow): boolean {
  return b.phase === 'Completed' || b.phase === 'PartiallyFailed';
}

export function restoreObject(oadpNs: string, name: string, backup: BackupRow, into: string | null): Record<string, unknown> {
  const mapping = into && backup.namespaces.length === 1 && backup.namespaces[0] !== '*' && into !== backup.namespaces[0]
    ? { namespaceMapping: { [backup.namespaces[0]]: into } }
    : {};
  return {
    apiVersion: VELERO, kind: 'Restore',
    metadata: { name, namespace: oadpNs, labels: { 'app.kubernetes.io/managed-by': 'openshiftpulse' } },
    spec: { backupName: backup.name, restorePVs: true, ...mapping },
  };
}

export const PHASE_TONE: Record<string, string> = {
  Completed: 'text-emerald-300',
  PartiallyFailed: 'text-amber-300',
  Failed: 'text-red-300',
  FailedValidation: 'text-red-300',
  InProgress: 'text-blue-300',
  New: 'text-faint',
  Deleting: 'text-faint',
};
