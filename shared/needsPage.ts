// Which draft rows "Needs you" shows, and what is selected. One rule matters most: ticking a whole group
// never selects a row you cannot see, and anything selected that is out of sight is counted and said.

/** Rows a draft group shows at first, and how many each "Show more" adds. */
export const DRAFTS_PER_PAGE = 10;

type Row = { id: string };

export function pageGroup<T extends Row>(items: T[], limit = DRAFTS_PER_PAGE): { shown: T[]; hidden: number } {
  const shown = items.slice(0, limit);
  return { shown, hidden: items.length - shown.length };
}

export const allPicked = (picked: ReadonlySet<string>, shown: Row[]) => shown.length > 0 && shown.every((r) => picked.has(r.id));

/** The group tick box: ticks the shown rows, or unticks them if all of them are ticked. Other rows stay as they are. */
export function toggleShown(picked: ReadonlySet<string>, shown: Row[]): Set<string> {
  const next = new Set(picked);
  const off = allPicked(picked, shown);
  for (const r of shown) { if (off) next.delete(r.id); else next.add(r.id); }
  return next;
}

/**
 * What "Approve selected" and "Say no to selected" act on: ticked rows that are still drafts.
 * `hidden` counts those not on screen (past "Show more", or left out by search or filters).
 */
export function selection<T extends Row>(picked: ReadonlySet<string>, drafts: T[], shown: Row[]): { items: T[]; hidden: number } {
  const visible = new Set(shown.map((r) => r.id));
  const items = drafts.filter((d) => picked.has(d.id));
  return { items, hidden: items.filter((d) => !visible.has(d.id)).length };
}

/** Said in the question before approving or saying no. Empty when everything it covers is on screen. */
export function hiddenWarning(hidden: number): string {
  if (!hidden) return '';
  return `${hidden} of them ${hidden === 1 ? 'is' : 'are'} not shown in the list right now. To check ${hidden === 1 ? 'it' : 'them'} first, press Cancel, then use Show more, or clear the search and filters.`;
}
