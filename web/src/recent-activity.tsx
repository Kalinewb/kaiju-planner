/**
 * Recent activity on the Overview, and on a Dashboard whose newest entries were records Claude created. It pages back
 * through the history until it has enough lines for you, because a burst of Claude's records can fill a whole page.
 * Loaded only when it is shown, so the first screen stays small.
 */
import { req } from './api.ts';
import type { HistoryItem } from './api.ts';
import { HISTORY_LIMIT, NO_ACTIVITY, historyEntries, ownerActivity } from './history-view.ts';
import { LoadState, fmtDate, useAsync } from './ui.tsx';

/** The kept entries of a project's history (or every project's, for `null`), newest first, until `want` lines are found or the history ends. */
export async function ownerHistory(pid: string | null, want: number): Promise<HistoryItem[]> {
  const kept: HistoryItem[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ; offset += HISTORY_LIMIT) {
    const page = await req<HistoryItem[]>('GET', `${pid ? `/projects/${pid}` : ''}/history?offset=${offset}&changes=0`);
    // An entry written while paging pushes the older ones down a place, so the next page can repeat one.
    for (const x of ownerActivity(page)) if (!seen.has(x.id)) { seen.add(x.id); kept.push(x); }
    if (page.length < HISTORY_LIMIT || historyEntries(kept).length >= want) return kept;
  }
}

/**
 * The newest `want` lines: every project's on the Overview (`pid` null, time on the right), one project's on its
 * Dashboard. `newest` is what the Dashboard's summary already holds (its newest entries); when none of them is left
 * out, or they are the whole history, they are enough and nothing more is asked for.
 */
export function RecentActivity({ pid, want, newest }: { pid: string | null; want: number; newest?: HistoryItem[] }) {
  const enough = newest && (newest.length < want || ownerActivity(newest).length === newest.length) ? ownerActivity(newest) : null;
  const r = useAsync(() => (enough ? Promise.resolve(null) : ownerHistory(pid, want)), [pid, want, !enough]);
  const items = enough ?? r.data;
  if (!items) return <LoadState error={r.error} onRetry={r.reload} />;
  const shown = historyEntries(items).slice(0, want);
  if (!shown.length) return <p className="text-muted">{NO_ACTIVITY}</p>;
  if (pid) return <ul className="space-y-1">{shown.map((h) => <li key={h.id} className="wrap-anywhere">{h.text} <span className="text-xs text-muted">{h.count > 1 ? 'latest ' : ''}{fmtDate(h.at)}</span></li>)}</ul>;
  return <ul className="divide-y divide-line">{shown.map((h) => <li key={h.id} className="flex justify-between gap-3 py-1.5"><span className="min-w-0 wrap-anywhere">{h.text}</span><span className="shrink-0 text-xs text-muted">{h.count > 1 ? 'latest ' : ''}{fmtDate(h.at)}</span></li>)}</ul>;
}
