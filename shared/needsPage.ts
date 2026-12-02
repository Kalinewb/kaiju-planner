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

/**
 * What an expanded draft shows for one field. Fields that point at another record (`*_id`) never show the id:
 * a component shows its path, and anything else gets a plain phrase. `pathOf` gives a component's path, or ''
 * when it is not in the list. `loaded` is true only once the list of components has arrived without an error;
 * until then an empty path says nothing about the component, so it is never called removed.
 */
export function detailValue(key: string, value: string, pathOf: (id: string) => string, loaded: boolean): string {
  if (!key.endsWith('_id')) return value;
  if (key === 'part_id' || key === 'parent_id') {
    const path = pathOf(value);
    if (path) return path;
    return loaded ? 'a component that was removed (see the Trash)' : 'a component (still loading)';
  }
  if (key === 'feature_id') return 'a linked feature';
  if (key === 'phase_id') return 'a roadmap phase';
  return 'another item';
}

/** One thing to put back after saying no. */
export type Undo = { title: string; run: () => Promise<unknown> };

// The server's answer when the item is back already (server/store.ts): nothing is left to do for it.
const alreadyBack = (x: unknown) => (x as { status?: unknown } | null)?.status === 409 && (x as Error).message === 'That item was already restored.';

/** Runs every undo, in order, even after one fails. Returns the titles of those that could not be put back. */
export async function runUndos(undos: Undo[]): Promise<string[]> {
  const failed: string[] = [];
  for (const u of undos) { try { await u.run(); } catch (x) { if (!alreadyBack(x)) failed.push(u.title); } }
  return failed;
}

/**
 * Undo for a feature marked Rejected: puts back the status it had. Pressing Undo is the owner's confirmation,
 * which the server asks for before anything becomes Completed again.
 */
export function featureUndo(setStatus: (id: string, status: string, confirmed: boolean) => unknown, item: { id: string; title: string; status: string }): Undo {
  const { id, status } = item;
  return { title: item.title || 'Untitled', run: async () => setStatus(id, status, status === 'Completed') };
}

/** Said after saying no. `titles` are the items that were said no to, not all that were asked. */
export const saidNoMessage = (titles: string[]) => (titles.length === 1 ? `Said no to "${titles[0]}"` : `Said no to ${titles.length} items`);

const named = (titles: string[]) => {
  const q = titles.map((t) => `"${t}"`);
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : q[0];
};

/**
 * Said when Undo did not bring everything back: which items, and what to do next. `trashed` went to the Trash;
 * `rejected` are features, which are only marked Rejected and so are not in the Trash. Empty when nothing failed.
 */
export function undoProblem(trashed: string[], rejected: string[]): string {
  const all = [...trashed, ...rejected];
  if (!all.length) return '';
  // Items are named again in a step only when the two kinds need different steps.
  const these = (t: string[]) => (t.length < all.length ? named(t) : t.length === 1 ? 'it' : 'them');
  const steps: string[] = [];
  if (trashed.length) steps.push(`restore ${these(trashed)} from the Trash`);
  if (rejected.length) steps.push(`open ${these(rejected)} in Features and change the status back from Rejected`);
  return `Could not bring back ${named(all)}. Check your connection, then ${steps.join(', and ')}.`;
}
