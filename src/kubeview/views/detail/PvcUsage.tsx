/**
 * PVC page: how full it is and when it fills (kubelet volume stats, a 7-day
 * linear fit), an Expand sized to last about 30 days, snapshots with
 * Snapshot now / Restore to a new PVC, and where it is attached.
 *
 * No metric is invented: without samples the card says so, and without
 * measurable growth there is no "full in" date. Snapshot and restore go
 * through a dry run before the real create, and never touch the claim or
 * the pod that mounts it.
 */
import { useQuery } from '@tanstack/react-query';
import { Camera, Loader2, Maximize2 } from 'lucide-react';
import { k8sGet, k8sList, sanitizePromQL } from '../../engine/query';
import { PulseError } from '../../engine/errors';
import { queryInstant, queryRange, metricsAvailableFor, type PrometheusSeries } from '../../components/metrics/prometheus';
import { MetricsChart } from '../../components/metrics/MetricsChart';
import { RemoteMetricsNotice } from '../../components/metrics/RemoteMetricsNotice';
import { LoadError } from '../../components/primitives/LoadError';
import { Button } from '../../components/primitives/Button';
import { useActionDialog } from '../../components/ActionDialog';
import { useCanI } from '../../hooks/useCanI';
import { useFleetStore } from '../../store/fleetStore';
import { CHART_COLORS } from '../../engine/colors';
import { formatBytesIEC } from '../../engine/format';
import { quantityToBytes, sendWrite, uniqueName } from '../../engine/workloadActions';
import {
  daysAt, fitGrowth, giQuantity, restoreRequest, snapshotClassFor, snapshotRequest, suggestSize,
  type Sample, type SnapshotClassLike,
} from '../../engine/pvcUsage';
import type { K8sResource } from '../../engine/renderers';
import { DetailSection } from './MetadataSections';
import { usePvcExpand } from './KindSections';

const DAY = 86_400;

interface PvcSpec { storageClassName?: string; volumeName?: string; accessModes?: string[]; resources?: { requests?: { storage?: string } } }

function points(series: PrometheusSeries[] | undefined): Sample[] {
  return (series?.[0]?.values ?? []).map(([t, v]) => ({ t: Number(t), v: Number(v) })).filter((p) => Number.isFinite(p.v));
}

export function PvcUsageSections({ pvc }: { pvc: K8sResource }) {
  return (
    <>
      <PvcUsageSection pvc={pvc} />
      <PvcSnapshotsSection pvc={pvc} />
      <PvcAttachmentSection pvc={pvc} />
    </>
  );
}

function PvcUsageSection({ pvc }: { pvc: K8sResource }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const remote = !metricsAvailableFor(clusterId);
  const ns = sanitizePromQL(pvc.metadata.namespace || '');
  const name = sanitizePromQL(pvc.metadata.name);
  const sel = `namespace="${ns}",persistentvolumeclaim="${name}"`;
  const end = Math.floor(Date.now() / 3_600_000) * 3600;
  const start = end - 14 * DAY;
  const { expand, reason, dialog: expandDialog } = usePvcExpand(pvc);

  const q = useQuery({
    queryKey: ['detail', 'pvc-usage', clusterId, ns, name, end],
    enabled: !remote,
    queryFn: async () => {
      const [used, capacity, inodes] = await Promise.all([
        queryRange(`max(kubelet_volume_stats_used_bytes{${sel}})`, start, end, 3600, clusterId),
        queryInstant(`max(kubelet_volume_stats_capacity_bytes{${sel}})`, undefined, clusterId),
        queryInstant(`max(kubelet_volume_stats_inodes_used{${sel}}) / max(kubelet_volume_stats_inodes{${sel}})`, undefined, clusterId),
      ]);
      return { used: points(used), capacity: capacity[0]?.value ?? null, inodes: inodes[0]?.value ?? null };
    },
    retry: false,
    staleTime: 5 * 60_000,
  });

  const title = 'Usage';
  if (remote) return <DetailSection title={title}><RemoteMetricsNotice what="Volume metrics" compact /></DetailSection>;
  if (q.isError) return <DetailSection title={title}><LoadError title="Volume metrics could not be loaded" error={q.error} onRetry={() => q.refetch()} /></DetailSection>;
  if (q.isLoading || !q.data) return <DetailSection title={title}><p className="flex items-center gap-2 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</p></DetailSection>;

  const { used, capacity, inodes } = q.data;
  const last = used[used.length - 1];
  if (!last || capacity === null) {
    return (
      <DetailSection title={title}>
        <p className="text-xs text-slate-400">The kubelet reports no usage for this claim. It reports only while a running pod mounts the volume, and some drivers (for example NFS) do not report at all.</p>
      </DetailSection>
    );
  }
  const growth = fitGrowth(used, capacity, end);
  const pct = last.v / capacity;
  const suggested = suggestSize(capacity, last.v, growth.perDay);
  const lasts = suggested ? daysAt(suggested, last.v, growth.perDay) : null;
  const daysLeft = growth.fullAt !== null ? (growth.fullAt - end) / DAY : null;
  const headline = daysLeft === null ? null : daysLeft < 1 ? 'Full within a day' : `Full in about ${Math.round(daysLeft)} day${Math.round(daysLeft) === 1 ? '' : 's'}`;

  // Projection: from the last sample to full (or to the chart's right edge).
  const projEnd = growth.fullAt !== null ? Math.min(growth.fullAt, end + 14 * DAY) : null;
  const projection = projEnd !== null && growth.perDay !== null
    ? [{ timestamp: last.t, value: last.v }, { timestamp: projEnd, value: last.v + (growth.perDay / DAY) * (projEnd - last.t) }]
    : [];
  const series = [
    { id: 'used', label: 'used', data: used.map((p) => ({ timestamp: p.t, value: p.v })), color: CHART_COLORS.blue, type: 'area' as const },
    ...(projection.length ? [{ id: 'proj', label: 'projected (7-day fit)', data: projection, color: CHART_COLORS.amber, dashed: true }] : []),
  ];

  return (
    <DetailSection title={title}>
      <div className="flex flex-col gap-3">
        {headline && <p className={`text-sm ${daysLeft !== null && daysLeft < 7 ? 'text-red-300' : 'text-amber-300'}`}>{headline}</p>}
        <dl className="grid grid-cols-3 gap-2 text-xs">
          <div><dt className="text-faint">Used</dt><dd className="text-slate-200">{formatBytesIEC(last.v)} / {formatBytesIEC(capacity)} · {(pct * 100).toFixed(0)}%</dd></div>
          <div><dt className="text-faint">Growth (7d)</dt><dd className="text-slate-200">{growth.perDay === null ? 'not measured' : `${formatBytesIEC(Math.max(0, growth.perDay))} / day`}</dd></div>
          <div><dt className="text-faint">Inodes</dt><dd className="text-slate-200">{inodes === null || !Number.isFinite(inodes) ? '—' : `${(inodes * 100).toFixed(0)}%`}</dd></div>
        </dl>
        <MetricsChart
          series={series}
          height={160}
          timeRange={[start, projEnd !== null ? Math.max(end, projEnd) : end]}
          yAxisFormat={formatBytesIEC}
          showLegend={series.length > 1}
          thresholds={[{ value: capacity, label: `capacity ${formatBytesIEC(capacity)}`, color: '#f87171' }]}
        />
        <p className="text-[11px] text-faint">kubelet volume stats · {growth.why ?? 'linear fit on the last 7 days'}</p>
        {suggested && pct >= 0.7 && (
          <div className="rounded-lg border border-slate-700 bg-slate-950/60 p-3 text-xs">
            <p className="font-medium text-slate-100">Expand to {giQuantity(suggested)}</p>
            <p className="mt-1 text-slate-400">
              At {formatBytesIEC(growth.perDay!)} a day, {giQuantity(suggested)} lasts about {Math.floor(lasts!)} days. Volumes cannot shrink back.
              If you would rather find what is growing first, ask Pulse.
            </p>
            <Button className="mt-2" size="sm" onClick={() => expand(giQuantity(suggested), `Suggested: ${giQuantity(suggested)} lasts about ${Math.floor(lasts!)} days at the current rate.`)} disabled={!!reason} title={reason ?? undefined}>
              <Maximize2 className="h-3.5 w-3.5" /> Expand to {giQuantity(suggested)}…
            </Button>
          </div>
        )}
      </div>
      {expandDialog}
    </DetailSection>
  );
}

interface Snapshot extends K8sResource {
  spec?: { source?: { persistentVolumeClaimName?: string }; volumeSnapshotClassName?: string };
  status?: { readyToUse?: boolean; restoreSize?: string; creationTime?: string; error?: { message?: string } };
}

function PvcSnapshotsSection({ pvc }: { pvc: K8sResource }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const ns = pvc.metadata.namespace || '';
  const name = pvc.metadata.name;
  const spec = pvc.spec as PvcSpec | undefined;
  const { allowed: canSnap } = useCanI('create', 'snapshot.storage.k8s.io', 'volumesnapshots', ns);
  const { allowed: canPvc } = useCanI('create', '', 'persistentvolumeclaims', ns);
  const { open, dialog } = useActionDialog();

  const q = useQuery({
    queryKey: ['detail', 'pvc-snapshots', clusterId, ns, name, spec?.volumeName],
    queryFn: async () => {
      let snapshots: Snapshot[] | null;
      try {
        snapshots = (await k8sList<Snapshot>(`/apis/snapshot.storage.k8s.io/v1/namespaces/${ns}/volumesnapshots`, undefined, clusterId))
          .filter((s) => s.spec?.source?.persistentVolumeClaimName === name);
      } catch (err) {
        if (err instanceof PulseError && err.statusCode === 404) snapshots = null; // API not installed
        else throw err;
      }
      const pv = spec?.volumeName
        ? await k8sGet<K8sResource>(`/api/v1/persistentvolumes/${spec.volumeName}`, clusterId).catch(() => null)
        : null;
      const driver = (pv?.spec as { csi?: { driver?: string } } | undefined)?.csi?.driver;
      const classes = snapshots === null ? [] : await k8sList<SnapshotClassLike & K8sResource>('/apis/snapshot.storage.k8s.io/v1/volumesnapshotclasses', undefined, clusterId).catch(() => []);
      return { snapshots, driver, cls: snapshotClassFor(classes, driver) };
    },
    refetchInterval: 30_000,
  });

  const snapshotNow = () => {
    const cls = q.data?.cls.name;
    if (!cls) return;
    open({
      title: `Snapshot ${name}?`,
      description: `Creates a VolumeSnapshot of ${name} with class ${cls}. A CSI snapshot is crash-consistent, not an application backup: flush or quiesce the application first if it needs a clean copy. The claim and its pod are not touched.`,
      confirmLabel: 'Take snapshot',
      inputs: [{ id: 'snap', label: 'Snapshot name', initial: uniqueName(name, 'snap'), validate: (v) => (/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(v) ? null : 'Lowercase letters, digits, - and .') }],
      run: async (cid, v) => {
        await sendWrite(snapshotRequest(ns, name, v.snap, cls, true), cid);
        return sendWrite(snapshotRequest(ns, name, v.snap, cls), cid);
      },
      success: (v) => `Snapshot ${v.snap} requested`,
      onDone: () => { void q.refetch(); },
    });
  };

  const restore = (snap: Snapshot) => {
    const size = snap.status?.restoreSize ?? spec?.resources?.requests?.storage ?? '';
    open({
      title: `Restore ${snap.metadata.name} to a new PVC`,
      description: `Creates a new claim in ${ns} from this snapshot. ${name} and the pod that mounts it are not touched; mount the copy yourself when it is ready.`,
      confirmLabel: 'Create PVC',
      inputs: [
        { id: 'pvc', label: 'New PVC name', initial: `${name}-restore`, validate: (v) => (/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(v) ? (v === name ? 'Pick a new name; this restores beside the original' : null) : 'Lowercase letters, digits, - and .') },
        {
          id: 'size', label: 'Size', initial: size,
          validate: (v) => {
            const b = quantityToBytes(v.trim());
            if (Number.isNaN(b)) return 'Use a Kubernetes quantity such as 50Gi';
            if (size && b < quantityToBytes(size)) return `At least the snapshot's ${size}`;
            return null;
          },
        },
      ],
      run: async (cid, v) => {
        await sendWrite(restoreRequest(ns, snap.metadata.name, v.pvc, v.size.trim(), spec?.storageClassName, spec?.accessModes, true), cid);
        return sendWrite(restoreRequest(ns, snap.metadata.name, v.pvc, v.size.trim(), spec?.storageClassName, spec?.accessModes), cid);
      },
      success: (v) => `PVC ${v.pvc} is being created from ${snap.metadata.name}`,
    });
  };

  const snapDisabled = !canSnap ? 'You do not have permission to create snapshots here' : (q.data?.cls.why ?? null);
  return (
    <DetailSection
      title="Snapshots"
      actions={q.data?.snapshots !== null && (
        <Button size="sm" variant="secondary" onClick={snapshotNow} disabled={!q.data || !!snapDisabled} title={snapDisabled ?? undefined}>
          <Camera className="h-3.5 w-3.5" /> Snapshot now…
        </Button>
      )}
    >
      {q.isError ? (
        <LoadError title="Snapshots could not be listed" error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading || !q.data ? (
        <p className="text-xs text-faint">Loading snapshots…</p>
      ) : q.data.snapshots === null ? (
        <p className="text-xs text-slate-400">The VolumeSnapshot API is not installed on this cluster.</p>
      ) : (
        <>
          {q.data.cls.name ? <p className="mb-2 text-[11px] text-faint">Class {q.data.cls.name} · crash-consistent, not an application backup</p>
            : q.data.cls.why && <p className="mb-2 text-xs text-slate-400">{q.data.cls.why}</p>}
          {q.data.snapshots.length === 0 ? (
            <p className="text-xs text-faint">No snapshots of this claim.</p>
          ) : (
            <table className="w-full text-xs">
              <thead><tr className="text-left text-faint"><th className="py-1 font-normal">Snapshot</th><th className="font-normal">Taken</th><th className="font-normal">Size</th><th className="font-normal">Ready</th><th className="font-normal" /></tr></thead>
              <tbody>
                {[...q.data.snapshots].sort((a, b) => (b.status?.creationTime ?? b.metadata.creationTimestamp ?? '').localeCompare(a.status?.creationTime ?? a.metadata.creationTimestamp ?? '')).map((s) => (
                  <tr key={s.metadata.name} className="border-t border-slate-800">
                    <td className="py-1 font-mono text-slate-200">{s.metadata.name}</td>
                    <td className="text-slate-400">{new Date(s.status?.creationTime ?? s.metadata.creationTimestamp ?? '').toLocaleString()}</td>
                    <td className="text-slate-400">{s.status?.restoreSize ?? '—'}</td>
                    <td className={s.status?.readyToUse ? 'text-emerald-400' : s.status?.error ? 'text-red-400' : 'text-amber-400'} title={s.status?.error?.message}>
                      {s.status?.readyToUse ? 'Ready' : s.status?.error ? 'Failed' : 'Not yet'}
                    </td>
                    <td className="text-right">
                      <Button size="sm" variant="secondary" onClick={() => restore(s)} disabled={!s.status?.readyToUse || !canPvc} title={!canPvc ? 'You do not have permission to create claims here' : !s.status?.readyToUse ? 'The snapshot is not ready to restore' : undefined}>
                        Restore to new PVC…
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {dialog}
    </DetailSection>
  );
}

interface VolumeAttachment extends K8sResource {
  spec?: { attacher?: string; nodeName?: string; source?: { persistentVolumeName?: string } };
  status?: { attached?: boolean; attachError?: { message?: string }; detachError?: { message?: string } };
}

function PvcAttachmentSection({ pvc }: { pvc: K8sResource }) {
  const clusterId = useFleetStore((s) => s.activeClusterId);
  const spec = pvc.spec as PvcSpec | undefined;
  const pv = spec?.volumeName;
  const q = useQuery({
    queryKey: ['detail', 'pvc-attachments', clusterId, pv],
    enabled: !!pv,
    queryFn: async () => (await k8sList<VolumeAttachment>('/apis/storage.k8s.io/v1/volumeattachments', undefined, clusterId))
      .filter((a) => a.spec?.source?.persistentVolumeName === pv),
    refetchInterval: 30_000,
  });
  if (!pv) return null;
  return (
    <DetailSection title="Attachment">
      {q.isError ? (
        <LoadError title="Volume attachments could not be read" error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <p className="text-xs text-faint">Loading…</p>
      ) : (q.data ?? []).length === 0 ? (
        <p className="text-xs text-faint">Not attached to any node. Volumes that need no attach step (for example NFS) never show one.</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          {q.data!.map((a) => (
            <div key={a.metadata.name} className="contents">
              <dt className="text-faint">Node</dt><dd className="text-slate-200">{a.spec?.nodeName ?? '—'}</dd>
              <dt className="text-faint">State</dt>
              <dd className={a.status?.attached ? 'text-emerald-400' : 'text-amber-400'}>
                {a.status?.attached ? 'attached' : 'not attached yet'}
                {a.status?.attachError?.message && <span className="text-red-300"> · {a.status.attachError.message}</span>}
                {a.status?.detachError?.message && <span className="text-red-300"> · detach: {a.status.detachError.message}</span>}
              </dd>
              <dt className="text-faint">Driver</dt><dd className="text-slate-200">{a.spec?.attacher ?? '—'}</dd>
            </div>
          ))}
        </dl>
      )}
    </DetailSection>
  );
}
