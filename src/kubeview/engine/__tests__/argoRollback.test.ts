/** Argo CD rollback: history-pinned sync, auto-sync paused and remembered, resumed exactly. */
import { describe, it, expect } from 'vitest';
import { PAUSED_ANNOTATION, currentEntry, pausedSettings, resumePatch, rollbackBlocked, rollbackPatch } from '../argoRollback';
import type { ArgoApplication } from '../types';

const app = (o: Partial<ArgoApplication> = {}): ArgoApplication => ({
  apiVersion: 'argoproj.io/v1alpha1', kind: 'Application',
  metadata: { name: 'shop', namespace: 'openshift-gitops', resourceVersion: '77' },
  spec: { project: 'default', destination: { namespace: 'shop' }, source: { repoURL: 'https://g/x', path: 'apps/shop', targetRevision: 'main' }, syncPolicy: { automated: { prune: true, selfHeal: true } } },
  status: {
    sync: { status: 'Synced', revision: 'ccc' }, health: { status: 'Healthy' },
    history: [
      { id: 3, revision: 'ccc', deployedAt: '2026-12-08T10:00:00Z', source: { repoURL: 'https://g/x', path: 'apps/shop', targetRevision: 'main' } },
      { id: 2, revision: 'bbb', deployedAt: '2026-12-07T10:00:00Z', source: { repoURL: 'https://g/x', path: 'apps/shop', targetRevision: 'main' } },
    ],
  },
  ...o,
} as ArgoApplication);

describe('rollback', () => {
  it('the newest history entry is the one deployed now and cannot be rolled back to', () => {
    const a = app();
    expect(currentEntry(a)?.id).toBe(3);
    expect(rollbackBlocked(a, a.status!.history![0])).toBe('This is the revision deployed now.');
    expect(rollbackBlocked(a, a.status!.history![1])).toBeNull();
  });

  it('a running operation blocks it', () => {
    const a = app({ operation: { sync: { revision: 'x' } } });
    expect(rollbackBlocked(a, a.status!.history![1])).toMatch(/operation is running/);
    // The deployed entry still reads as deployed, not as blocked.
    expect(rollbackBlocked(a, a.status!.history![0])).toBe('This is the revision deployed now.');
  });

  it('syncs to the history revision and source, pausing auto-sync and remembering it', () => {
    const a = app();
    expect(rollbackPatch(a, a.status!.history![1])).toEqual({
      metadata: { resourceVersion: '77', annotations: { [PAUSED_ANNOTATION]: '{"prune":true,"selfHeal":true}' } },
      spec: { syncPolicy: { automated: null } },
      operation: {
        initiatedBy: { username: 'pulse-ui' },
        info: [{ name: 'Reason', value: 'Rollback to history 2' }],
        sync: { revision: 'bbb', source: { repoURL: 'https://g/x', path: 'apps/shop', targetRevision: 'main' } },
      },
    });
  });

  it('without auto-sync nothing is paused', () => {
    const a = app({ spec: { project: 'default', destination: {}, source: { repoURL: 'r' } } });
    const p = rollbackPatch(a, a.status!.history![1]);
    expect(p.spec).toBeUndefined();
    expect(p.metadata).toEqual({ resourceVersion: '77' });
  });

  it('multi-source entries pin every source revision', () => {
    const a = app();
    const entry = { id: 1, revision: 'r1', revisions: ['r1', 'v2.0.0'], deployedAt: 'x', sources: [{ repoURL: 'a' }, { repoURL: 'b', chart: 'c' }] };
    expect((rollbackPatch(a, entry).operation as { sync: unknown }).sync).toEqual({ revisions: ['r1', 'v2.0.0'], sources: entry.sources });
  });
});

describe('resume', () => {
  it('restores exactly the settings Pulse paused and removes the note', () => {
    const a = app({ metadata: { name: 'shop', namespace: 'openshift-gitops', resourceVersion: '80', annotations: { [PAUSED_ANNOTATION]: '{"prune":true,"selfHeal":false}' } } });
    expect(pausedSettings(a)).toEqual({ prune: true, selfHeal: false });
    expect(resumePatch(a)).toEqual({
      metadata: { resourceVersion: '80', annotations: { [PAUSED_ANNOTATION]: null } },
      spec: { syncPolicy: { automated: { prune: true, selfHeal: false } } },
    });
  });

  it('a garbled note resumes plain auto-sync; no note means Pulse did not pause it', () => {
    expect(pausedSettings(app({ metadata: { name: 'x', annotations: { [PAUSED_ANNOTATION]: '{oops' } } }))).toEqual({});
    expect(pausedSettings(app())).toBeNull();
  });
});
