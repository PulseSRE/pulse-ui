import { useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react';
import { Button } from '../../components/primitives/Button';
import { fetchResetPreview, resetInbox, type InboxResetPreview, type InboxResetResult } from '../../engine/inboxApi';
import { useInboxStore } from '../../store/inboxStore';

/**
 * Re-baseline the inbox: archive what is open, then count from now.
 *
 * The confirmation names what it is about to take rather than asking a generic
 * "are you sure?". Pinned and claimed items go too — that is what a reset
 * means — but taking somebody's marked work silently is not the same as taking
 * it with their agreement.
 */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The sentence the confirmation leads with. It counts what the reset archives
 * (every open item, snoozed and informational ones included), not the
 * needs-attention figure, which leaves those out. Without a preview (an older
 * agent, or the read failed) it gives no number rather than a wrong one.
 */
export function resetSentence(preview: InboxResetPreview | null): string {
  if (!preview) return 'Archive every open item, snoozed and informational ones included, and count from now.';
  const marked = [
    preview.pinned > 0 ? `${preview.pinned} pinned` : '',
    preview.claimed > 0 ? `${preview.claimed} claimed` : '',
  ].filter(Boolean);
  const items = `${plural(preview.items, 'open item')}${marked.length ? ` (${marked.join(', ')})` : ''}`;
  const episodes = preview.episodes ? ` and close ${plural(preview.episodes, 'episode')}` : '';
  return `Archive ${items}${episodes}, and count from now.`;
}

export function InboxResetButton() {
  const refresh = useInboxStore((s) => s.refresh);
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState<InboxResetPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<InboxResetResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setConfirming(true);
    setPreview(null);
    setPreviewing(true);
    try {
      setPreview(await fetchResetPreview());
    } catch {
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  }

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const outcome = await resetInbox();
      setResult(outcome);
      setConfirming(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reset failed');
    } finally {
      setRunning(false);
    }
  }

  if (result) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-400" role="status">
        <span>
          Counting from now — {result.items_archived} item{result.items_archived === 1 ? '' : 's'} archived
          {result.episodes_closed > 0 && `, ${result.episodes_closed} episode${result.episodes_closed === 1 ? '' : 's'} closed`}
          {result.rescanned ? '. Rescanned.' : '. Rescan failed, next cycle will refill.'}
        </span>
        <button onClick={() => setResult(null)} className="text-faint hover:text-slate-300 underline">
          Dismiss
        </button>
      </div>
    );
  }

  if (confirming) {
    return (
      <div className="flex items-center gap-3 px-3 py-2 rounded-md bg-slate-800 border border-slate-700">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
        <div className="text-xs text-slate-300">
          <div data-testid="reset-sentence">
            {previewing ? 'Counting what a reset would archive…' : resetSentence(preview)}
          </div>
          <div className="text-faint">
            Nothing is deleted — archived items keep their history. Anything still wrong comes straight back
            on the rescan.
          </div>
          {error && <div className="text-red-400 mt-1">{error}</div>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button size="sm" onClick={run} disabled={running || previewing}>
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Reset'}
          </Button>
          <button
            onClick={() => setConfirming(false)}
            disabled={running}
            className="text-xs text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {error && <span className="text-xs text-red-400">{error}</span>}
      <Button
        size="sm"
        variant="ghost"
        onClick={confirm}
        title="Archive everything open and count from now"
      >
        <RotateCcw className="w-4 h-4 mr-1" />
        Reset
      </Button>
    </div>
  );
}
