/** OADP: backup location choice, Backup and Restore objects, and status rows. */
import { describe, it, expect } from 'vitest';
import { backupObject, backupRows, bslsOf, parseNamespaces, pickBsl, restorable, restoreObject, validateBackup } from '../oadp';
import type { K8sResource } from '../renderers';

const r = (o: Record<string, unknown>) => o as unknown as K8sResource;

describe('backup locations', () => {
  const bsls = bslsOf([
    r({ metadata: { name: 'old' }, spec: { provider: 'aws', objectStorage: { bucket: 'b1' } }, status: { phase: 'Available' } }),
    r({ metadata: { name: 'main' }, spec: { default: true, provider: 'aws' }, status: { phase: 'Unavailable', message: 'access denied' } }),
    r({ metadata: { name: 'dr' }, spec: { provider: 'gcp' }, status: { phase: 'Available' } }),
  ]);
  it('reads phase, default, provider and bucket', () => {
    expect(bsls[0]).toEqual({ name: 'old', phase: 'Available', isDefault: false, provider: 'aws', bucket: 'b1', message: undefined });
    expect(bsls[1].message).toBe('access denied');
  });
  it('prefers the default when it is Available, else the first Available, else none', () => {
    expect(pickBsl(bsls)?.name).toBe('old');
    expect(pickBsl(bslsOf([r({ metadata: { name: 'd' }, spec: { default: true }, status: { phase: 'Available' } }), r({ metadata: { name: 'x' }, status: { phase: 'Available' } })]))?.name).toBe('d');
    expect(pickBsl([bsls[1]])).toBeNull();
  });
});

describe('backup', () => {
  it('validates name, namespaces and TTL', () => {
    expect(validateBackup('Bad', ['a'], '720h')).toMatch(/Backup name/);
    expect(validateBackup('b', [], '720h')).toMatch(/at least one namespace/);
    expect(validateBackup('b', ['ok', 'No_Way'], '720h')).toMatch(/No_Way is not a namespace/);
    expect(validateBackup('b', ['ok'], 'forever')).toMatch(/duration/);
    expect(validateBackup('b', ['ok'], '168h')).toBeNull();
  });
  it('parses namespaces from commas, spaces or lines, without duplicates', () => {
    expect(parseNamespaces('shop, payments\nshop  db')).toEqual(['shop', 'payments', 'db']);
  });
  it('builds a labelled Backup in the OADP namespace with the chosen volume mode', () => {
    expect(backupObject('openshift-adp', 'shop-1209', ['shop'], 'old', '720h', 'filesystem')).toEqual({
      apiVersion: 'velero.io/v1', kind: 'Backup',
      metadata: { name: 'shop-1209', namespace: 'openshift-adp', labels: { 'app.kubernetes.io/managed-by': 'openshiftpulse' } },
      spec: { includedNamespaces: ['shop'], storageLocation: 'old', ttl: '720h', snapshotVolumes: false, defaultVolumesToFsBackup: true },
    });
    expect((backupObject('n', 'b', ['a'], 'l', '1h', 'snapshot').spec as Record<string, unknown>).snapshotVolumes).toBe(true);
  });
});

describe('rows and restore', () => {
  const rows = backupRows([
    r({ metadata: { name: 'old' }, spec: { includedNamespaces: ['shop'] }, status: { phase: 'Completed', startTimestamp: '2026-12-01T00:00:00Z', progress: { itemsBackedUp: 40, totalItems: 40 } } }),
    r({ metadata: { name: 'new' }, spec: { includedNamespaces: ['shop', 'db'] }, status: { phase: 'PartiallyFailed', startTimestamp: '2026-12-08T00:00:00Z', errors: 2, warnings: 5 } }),
    r({ metadata: { name: 'broke' }, spec: {}, status: { phase: 'Failed', failureReason: 'location unavailable' } }),
  ]);
  it('newest first, with progress, counts and failure reason', () => {
    expect(rows.map((b) => b.name)).toEqual(['new', 'old', 'broke']);
    expect(rows[1].items).toEqual({ done: 40, total: 40 });
    expect(rows[0]).toMatchObject({ errors: 2, warnings: 5 });
    expect(rows[2]).toMatchObject({ namespaces: ['*'], failure: 'location unavailable' });
  });
  it('only finished backups can be restored', () => {
    expect(rows.map(restorable)).toEqual([true, true, false]);
  });
  it('restores in place, or into a new namespace when the backup has exactly one', () => {
    const old = rows[1];
    expect(restoreObject('openshift-adp', 'r1', old, null).spec).toEqual({ backupName: 'old', restorePVs: true });
    expect(restoreObject('openshift-adp', 'r1', old, 'shop-restored').spec).toEqual({ backupName: 'old', restorePVs: true, namespaceMapping: { shop: 'shop-restored' } });
    expect(restoreObject('openshift-adp', 'r1', old, 'shop').spec).toEqual({ backupName: 'old', restorePVs: true });
    expect(restoreObject('openshift-adp', 'r1', rows[0], 'elsewhere').spec).toEqual({ backupName: 'new', restorePVs: true });
  });
});
