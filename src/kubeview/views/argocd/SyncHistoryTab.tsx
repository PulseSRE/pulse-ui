import React from 'react';
import { GitCommit, CheckCircle, Clock, ExternalLink, History, Play } from 'lucide-react';
import { k8sPatch } from '../../engine/query';
import { useActionDialog } from '../../components/ActionDialog';
import { Button } from '../../components/primitives/Button';
import { useCanI } from '../../hooks/useCanI';
import { appPath, pausedSettings, resumePatch, rollbackBlocked, rollbackPatch } from '../../engine/argoRollback';
import { cn } from '@/lib/utils';
import type { ArgoApplication, ArgoSyncHistoryEntry } from '../../engine/types';
import { Card } from '../../components/primitives/Card';
import { buildCommitUrl } from '../../engine/gitUtils';
import { formatRelative, formatTimestamp } from '../../engine/format';

interface SyncHistoryTabProps {
  applications: ArgoApplication[];
  go: (path: string, title: string) => void;
}

interface FlatHistoryEntry extends ArgoSyncHistoryEntry {
  appName: string;
  appNamespace: string;
  repoURL?: string;
  app: ArgoApplication;
}

const MERGE = 'application/merge-patch+json';

function RollbackButton({ entry }: { entry: FlatHistoryEntry }) {
  const { allowed } = useCanI('patch', 'argoproj.io', 'applications', entry.appNamespace);
  const { open, dialog } = useActionDialog();
  const blocked = rollbackBlocked(entry.app, entry);
  if (blocked === 'This is the revision deployed now.') return <span className="text-[11px] text-emerald-400">deployed now</span>;
  const auto = !!entry.app.spec?.syncPolicy?.automated;
  const onClick = () => open({
    title: `Roll ${entry.appName} back to ${entry.revision.slice(0, 7)}?`,
    description: `Argo CD applies revision ${entry.revision.slice(0, 7)} from its history (deployed ${formatRelative(entry.deployedAt)}), the same as argocd app rollback.${auto
      ? ' Auto-sync is on and would put Git HEAD straight back, so it is turned off. Pulse remembers its settings: use Resume auto-sync here once Git is fixed.'
      : ''} The rolled-back state shows as OutOfSync until Git matches it. The change only applies if the Application has not changed since this page read it.`,
    confirmLabel: 'Roll back',
    variant: 'warning',
    run: (cid) => k8sPatch(appPath(entry.app), rollbackPatch(entry.app, entry), MERGE, cid),
    success: `Rolling ${entry.appName} back to ${entry.revision.slice(0, 7)}`,
    successDetail: auto ? 'Auto-sync is paused for this application.' : undefined,
  });
  return (
    <>
      <Button size="sm" variant="secondary" onClick={onClick} disabled={!!blocked || !allowed}
        title={blocked ?? (allowed ? undefined : `You do not have permission to change Applications in ${entry.appNamespace}`)}>
        <History className="h-3.5 w-3.5" /> Roll back to this…
      </Button>
      {dialog}
    </>
  );
}

function PausedApps({ applications }: { applications: ArgoApplication[] }) {
  const paused = applications.filter((a) => pausedSettings(a) !== null && !a.spec?.syncPolicy?.automated);
  const { open, dialog } = useActionDialog();
  if (!paused.length) return null;
  return (
    <Card className="mb-3 p-3">
      <p className="mb-2 text-xs text-amber-300">Auto-sync paused by a Pulse rollback. These applications stay on the rolled-back revision until it is resumed.</p>
      <ul className="flex flex-col gap-1.5">
        {paused.map((a) => (
          <li key={`${a.metadata.namespace}/${a.metadata.name}`} className="flex items-center gap-2 text-xs">
            <span className="text-slate-200">{a.metadata.name}</span>
            <span className="text-faint">{a.metadata.namespace}</span>
            <Button className="ml-auto" size="sm" variant="secondary" onClick={() => open({
              title: `Resume auto-sync for ${a.metadata.name}?`,
              description: 'Restores the automated sync settings it had before the rollback. Argo CD then syncs it to what Git says, replacing the rolled-back revision.',
              confirmLabel: 'Resume auto-sync',
              run: (cid) => k8sPatch(appPath(a), resumePatch(a), MERGE, cid),
              success: `Auto-sync resumed for ${a.metadata.name}`,
            })}>
              <Play className="h-3.5 w-3.5" /> Resume auto-sync…
            </Button>
          </li>
        ))}
      </ul>
      {dialog}
    </Card>
  );
}

export function SyncHistoryTab({ applications, go }: SyncHistoryTabProps) {
  const allHistory = React.useMemo(() => {
    const entries: FlatHistoryEntry[] = [];
    for (const app of applications) {
      const source = app.spec?.source || app.spec?.sources?.[0];
      for (const h of app.status?.history || []) {
        entries.push({
          ...h,
          appName: app.metadata.name,
          appNamespace: app.metadata.namespace || '',
          repoURL: source?.repoURL,
          app,
        });
      }
    }
    return entries.sort((a, b) =>
      new Date(b.deployedAt).getTime() - new Date(a.deployedAt).getTime()
    );
  }, [applications]);

  if (allHistory.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-48">
        <PausedApps applications={applications} />
        <p className="text-slate-400 text-sm">No sync history available</p>
      </div>
    );
  }

  return (
    <>
    <PausedApps applications={applications} />
    <Card>
      <div className="divide-y divide-slate-800">
        {allHistory.slice(0, 50).map((entry, i) => {
          const shortSha = entry.revision?.slice(0, 7);
          const deployedAt = new Date(entry.deployedAt);
          const ago = formatRelative(entry.deployedAt);
          const commitUrl = entry.repoURL && entry.revision
            ? buildCommitUrl(entry.repoURL, entry.revision)
            : null;

          return (
            <div key={`${entry.appName}-${entry.id}-${i}`} className="flex items-center gap-3 px-4 py-3">
              <GitCommit className="w-4 h-4 text-blue-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => go(`/r/argoproj.io~v1alpha1~applications/${entry.appNamespace}/${entry.appName}`, entry.appName)}
                    className="text-sm font-medium text-blue-400 hover:text-blue-300"
                  >
                    {entry.appName}
                  </button>
                  {shortSha && (
                    commitUrl ? (
                      <a href={commitUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-mono text-slate-400 hover:text-blue-300 flex items-center gap-0.5">
                        {shortSha} <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    ) : (
                      <span className="text-xs font-mono text-faint">{shortSha}</span>
                    )
                  )}
                </div>
                {entry.source?.path && (
                  <span className="text-xs text-faint">{entry.source.path}</span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-xs text-faint shrink-0">
                <Clock className="w-3 h-3" />
                <span title={formatTimestamp(deployedAt)}>{ago}</span>
              </div>
              <RollbackButton entry={entry} />
            </div>
          );
        })}
      </div>
    </Card>
    </>
  );
}
