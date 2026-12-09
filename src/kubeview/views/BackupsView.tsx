/**
 * App backup and restore with OADP: back up namespaces to a backup location,
 * see each backup's outcome, and restore one — in place or into a new
 * namespace. Every create is a dry run first, then the real one.
 *
 * When OADP is not installed or no location is usable, the page says so and
 * links to what fixes it rather than offering actions that would fail.
 */
import { useQuery } from '@tanstack/react-query';
import { ArchiveRestore, Loader2, ShieldCheck } from 'lucide-react';
import { k8sCreate, k8sList } from '../engine/query';
import { PulseError } from '../engine/errors';
import { useFleetStore } from '../store/fleetStore';
import { useUIStore } from '../store/uiStore';
import { useCanI } from '../hooks/useCanI';
import { useNavigateTab } from '../hooks/useNavigateTab';
import { useActionDialog } from '../components/ActionDialog';
import { PageHeader } from '../components/primitives/PageHeader';
import { Card } from '../components/primitives/Card';
import { Button } from '../components/primitives/Button';
import { LoadError } from '../components/primitives/LoadError';
import { uniqueName } from '../engine/workloadActions';
import {
  DPA_PATH, PHASE_TONE, VELERO, backupObject, backupRows, bslsOf, parseNamespaces, pickBsl, restorable, restoreObject, validateBackup,
  type BackupRow, type VolumeMode,
} from '../engine/oadp';
import type { K8sResource } from '../engine/renderers';

const when = (t?: string) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export default function BackupsView() {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const selectedNs = useUIStore((s) => s.selectedNamespace);
  const go = useNavigateTab();
  const { open, dialog } = useActionDialog();

  const q = useQuery({
    queryKey: ['backups', clusterId],
    queryFn: async () => {
      let dpas: K8sResource[];
      try {
        dpas = await k8sList<K8sResource>(DPA_PATH, undefined, clusterId);
      } catch (e) {
        if (e instanceof PulseError && e.statusCode === 404) return { installed: false as const };
        throw e;
      }
      if (dpas.length === 0) return { installed: true as const, ns: null };
      const ns = dpas[0].metadata.namespace!;
      const [bsl, backups, restores] = await Promise.all([
        k8sList<K8sResource>(`/apis/${VELERO}/namespaces/${ns}/backupstoragelocations`, undefined, clusterId),
        k8sList<K8sResource>(`/apis/${VELERO}/namespaces/${ns}/backups`, undefined, clusterId),
        k8sList<K8sResource>(`/apis/${VELERO}/namespaces/${ns}/restores`, undefined, clusterId),
      ]);
      return { installed: true as const, ns, bsls: bslsOf(bsl), backups: backupRows(backups), restores };
    },
    refetchInterval: 15_000,
    retry: false,
  });
  const ns = q.data && q.data.installed ? q.data.ns : null;
  const { allowed: canBackup } = useCanI('create', 'velero.io', 'backups', ns ?? undefined, undefined, { enabled: !!ns });
  const { allowed: canRestore } = useCanI('create', 'velero.io', 'restores', ns ?? undefined, undefined, { enabled: !!ns });

  const header = <PageHeader title="Backups" subtitle="Back up and restore applications with OpenShift API for Data Protection (OADP)" />;
  if (q.isError) return <div className="mx-auto max-w-6xl p-6">{header}<LoadError title="Backups could not be read" error={q.error} onRetry={() => q.refetch()} /></div>;
  if (q.isLoading || !q.data) return <div className="mx-auto max-w-6xl p-6">{header}<p className="flex items-center gap-2 text-sm text-faint"><Loader2 className="h-4 w-4 animate-spin" /> Looking for OADP…</p></div>;
  if (!q.data.installed || !q.data.ns) {
    return (
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
        {header}
        <Card className="p-4 text-sm text-slate-300">
          {!q.data.installed ? 'OADP is not installed on this cluster.' : 'OADP is installed but has no DataProtectionApplication, so there is nowhere to back up to.'}
          <div className="mt-3">
            <Button size="sm" variant="secondary" onClick={() => go(q.data.installed ? '/create/oadp.openshift.io~v1alpha1~dataprotectionapplications' : '/operators?q=oadp', q.data.installed ? 'Create DPA' : 'Operators')}>
              {q.data.installed ? 'Create a DataProtectionApplication' : 'Install OADP from Operators'}
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const { bsls, backups, restores } = q.data;
  const oadpNs: string = q.data.ns;
  const target = pickBsl(bsls);
  const backupBlocked = !target ? 'No backup location is Available' : !canBackup ? `You do not have permission to create backups in ${ns}` : null;

  const backup = () => open({
    title: 'Back up namespaces',
    description: `Creates a Velero Backup in ${ns}: every object in the namespaces, and their volumes as chosen. Checked with a dry run first.`,
    confirmLabel: 'Back up',
    inputs: [
      { id: 'namespaces', label: 'Namespaces', initial: selectedNs && selectedNs !== '*' ? selectedNs : '', placeholder: 'shop, payments' },
      { id: 'name', label: 'Backup name', initial: uniqueName(selectedNs && selectedNs !== '*' ? selectedNs : 'backup', 'bk'),
        validate: (v, all) => validateBackup(v, parseNamespaces(all.namespaces ?? ''), all.ttl ?? '') },
      { id: 'ttl', label: 'Keep for', initial: '720h' },
      { id: 'volumes', label: 'Volumes', initial: 'snapshot', options: [
        { value: 'snapshot', label: 'Volume snapshots (CSI)' },
        { value: 'filesystem', label: 'Copy files (file system backup)' },
        { value: 'skip', label: 'Do not back up volume data' },
      ] },
      { id: 'location', label: 'Backup location', initial: target!.name,
        options: bsls.filter((b) => b.phase === 'Available').map((b) => ({ value: b.name, label: `${b.name}${b.provider ? ` (${b.provider}${b.bucket ? ` ${b.bucket}` : ''})` : ''}${b.isDefault ? ' · default' : ''}` })) },
    ],
    warning: (v) => (v.volumes === 'skip' ? 'Volume data will not be in this backup: restoring it gives empty volumes.' : null),
    run: async (cid, v) => {
      const body = backupObject(oadpNs, v.name, parseNamespaces(v.namespaces), v.location, v.ttl, v.volumes as VolumeMode);
      const path = `/apis/${VELERO}/namespaces/${oadpNs}/backups`;
      await k8sCreate(`${path}?dryRun=All`, body, cid);
      return k8sCreate(path, body, cid);
    },
    success: (v) => `Backup ${v.name} started`,
    onDone: () => { void q.refetch(); },
  });

  const restore = (b: BackupRow) => {
    const single = b.namespaces.length === 1 && b.namespaces[0] !== '*';
    open({
      title: `Restore ${b.name}?`,
      description: single
        ? `Restores ${b.namespaces[0]} from this backup. Into the same namespace, objects that already exist are skipped, not overwritten; into a new name, everything is restored there and the original is untouched.`
        : `Restores ${b.namespaces.join(', ')} into the same namespaces. Objects that already exist are skipped, not overwritten.`,
      confirmLabel: 'Restore',
      variant: 'warning',
      inputs: [
        { id: 'name', label: 'Restore name', initial: uniqueName(b.name, 'rs'), validate: (v) => (/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(v) ? null : 'Lowercase letters, digits and -') },
        single
          ? { id: 'into', label: 'Into namespace', initial: `${b.namespaces[0]}-restored`, validate: (v) => (/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(v.trim()) ? null : 'A namespace name') }
          : { id: 'into', label: 'Into namespaces', initial: 'the same namespaces', readOnly: true },
      ],
      warning: (v) => (single && v.into?.trim() === b.namespaces[0] ? `Restoring into ${b.namespaces[0]} itself: existing objects stay as they are, so this only brings back what was deleted.` : null),
      run: async (cid, v) => {
        const body = restoreObject(oadpNs, v.name, b, single ? v.into.trim() : null);
        const path = `/apis/${VELERO}/namespaces/${oadpNs}/restores`;
        await k8sCreate(`${path}?dryRun=All`, body, cid);
        return k8sCreate(path, body, cid);
      },
      success: (v) => `Restore ${v.name} started`,
      onDone: () => { void q.refetch(); },
    });
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
      {header}
      <Card className="flex flex-wrap items-center gap-3 p-4 text-xs">
        <ShieldCheck className="h-4 w-4 text-faint" />
        <span className="text-slate-300">OADP in {ns}</span>
        {bsls.map((b) => (
          <span key={b.name} className={b.phase === 'Available' ? 'text-emerald-300' : 'text-red-300'} title={b.message}>
            {b.name}{b.isDefault ? ' (default)' : ''}: {b.phase}{b.phase !== 'Available' && b.message ? ` — ${b.message}` : ''}
          </span>
        ))}
        {bsls.length === 0 && <span className="text-red-300">No backup location configured</span>}
        <Button className="ml-auto" size="sm" onClick={backup} disabled={!!backupBlocked} title={backupBlocked ?? undefined}>Back up namespaces…</Button>
      </Card>

      <Card className="p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-100">Backups</h2>
        {backups.length === 0 ? <p className="text-xs text-faint">No backups yet.</p> : (
          <table className="w-full text-xs">
            <thead><tr className="text-left text-faint"><th className="py-1 font-normal">Backup</th><th className="font-normal">Namespaces</th><th className="font-normal">Status</th><th className="font-normal">Started</th><th className="font-normal">Expires</th><th /></tr></thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.name} className="border-t border-slate-800 align-top">
                  <td className="py-1.5 font-mono text-slate-200">{b.name}</td>
                  <td className="text-slate-300">{b.namespaces.join(', ')}</td>
                  <td className={PHASE_TONE[b.phase] ?? 'text-slate-300'}>
                    {b.phase}{b.items && b.phase === 'InProgress' ? ` ${b.items.done}/${b.items.total}` : ''}
                    {(b.errors > 0 || b.warnings > 0) && <span className="text-faint"> · {b.errors} errors, {b.warnings} warnings</span>}
                    {b.failure && <div className="text-red-300">{b.failure}</div>}
                  </td>
                  <td className="text-slate-400">{when(b.started)}</td>
                  <td className="text-slate-400">{when(b.expires)}</td>
                  <td className="text-right">
                    <Button size="sm" variant="secondary" onClick={() => restore(b)} disabled={!restorable(b) || !canRestore}
                      title={!restorable(b) ? 'Only a finished backup can be restored' : !canRestore ? `You do not have permission to create restores in ${ns}` : undefined}>
                      <ArchiveRestore className="h-3.5 w-3.5" /> Restore…
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {restores.length > 0 && (
        <Card className="p-4">
          <h2 className="mb-2 text-sm font-semibold text-slate-100">Restores</h2>
          <table className="w-full text-xs">
            <tbody>
              {restores.map((r) => {
                const st = (r.status ?? {}) as { phase?: string; errors?: number; warnings?: number; failureReason?: string; startTimestamp?: string };
                const sp = (r.spec ?? {}) as { backupName?: string; namespaceMapping?: Record<string, string> };
                return (
                  <tr key={r.metadata.name} className="border-t border-slate-800 first:border-t-0">
                    <td className="py-1.5 font-mono text-slate-200">{r.metadata.name}</td>
                    <td className="text-slate-400">from {sp.backupName}{sp.namespaceMapping ? ` → ${Object.entries(sp.namespaceMapping).map(([a, b]) => `${a} as ${b}`).join(', ')}` : ''}</td>
                    <td className={PHASE_TONE[st.phase ?? 'New'] ?? 'text-slate-300'}>{st.phase ?? 'New'}{(st.errors || st.warnings) ? ` · ${st.errors ?? 0} errors, ${st.warnings ?? 0} warnings` : ''}{st.failureReason ? ` — ${st.failureReason}` : ''}</td>
                    <td className="text-slate-400">{when(st.startTimestamp)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {dialog}
    </div>
  );
}
