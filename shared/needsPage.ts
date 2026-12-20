// Which draft rows "Needs you" shows, and what is selected. One rule matters most: ticking a whole group
// never selects a row you cannot see, and anything selected that is out of sight is counted and said.
import { KINDS } from './schema.ts';
import { pathTo } from './tree.ts';
import type { Entity } from './schema.ts';

/** Rows a draft group shows at first, and how many each "Show more" adds. */
export const DRAFTS_PER_PAGE = 10;

type Row = { id: string };

/**
 * Where a row on Needs you is, as the names of its components joined with " › ". The planner gives a component
 * its own id as `part_id`, so a component is placed by the one it is inside: nothing for a top-level one, never its
 * own name. Every other kind of row is placed by its own `part_id`.
 */
export function rowPlace(parts: Entity[], row: { id: string; kind: string; part_id: string }): string {
  if (row.kind === 'part') return pathTo(parts, row.id).slice(0, -1).map((x) => x.title).join(' › ');
  return row.part_id ? pathTo(parts, row.part_id).map((x) => x.title).join(' › ') : '';
}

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

/**
 * The fields of a turned-down edit to read, each with its label. Empty and hidden fields are left out, and a field that
 * points at another record is worded as in detailValue, except that a component not found yet is just "a component".
 */
export function turnedDownFields(kind: string, data: Record<string, string>, pathOf: (id: string) => string, loaded: boolean): { key: string; label: string; text: string }[] {
  const fields = KINDS[kind]?.fields ?? [];
  return Object.entries(data).flatMap(([key, value]) => {
    const field = fields.find((f) => f.key === key);
    if (key === 'origin' || field?.hidden || typeof value !== 'string' || !value.trim()) return [];
    const unknownComponent = (key === 'part_id' || key === 'parent_id') && !loaded && !pathOf(value);
    return [{ key, label: field?.label ?? key, text: unknownComponent ? 'a component' : detailValue(key, value, pathOf, loaded) }];
  });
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

/** Where the page of a record shows the edits turned down on it (TurnedDownEdits in web/src/read-view.tsx). */
export const TURNED_DOWN_HEADING = 'Edits you turned down';

/**
 * Undo for an edit that was turned down: puts the turned-down text back, as an edit that waits for approval again.
 * `if_updated_at` makes sure it never writes over a change made after the No.
 */
export function editUndo(update: (id: string, b: { data: Record<string, string>; if_updated_at: string }) => unknown, item: { id: string; title: string }, r: { entity: { updated_at: string }; turned_down: Record<string, string> }): Undo {
  return { title: item.title || 'Untitled', run: async () => update(item.id, { data: r.turned_down, if_updated_at: r.entity.updated_at }) };
}

/**
 * What the "Say no to selected" question says will happen, for exactly the items ticked: an edit to something approved
 * is only turned down; anything never approved is marked Rejected (a feature) or goes to the Trash.
 */
export function sayNoWords(items: { kind: string; edited?: boolean }[]): string {
  const edits = items.filter((d) => d.edited).length;
  const fresh = items.length - edits;
  const words: string[] = [];
  if (edits) {
    const what = fresh ? `For the ${edits} edited since ${edits === 1 ? 'it was' : 'they were'} approved, only the edit${edits === 1 ? ' is' : 's are'} turned down:`
      : `Only the edit${edits === 1 ? ' is' : 's are'} turned down:`;
    words.push(`${what} the approved version comes back, the status stays the same, and the turned-down text is kept on ${edits === 1 ? 'its page' : 'their pages'}.`);
  }
  if (fresh) words.push(`${edits ? 'Of the others, features' : 'Features'} are marked Rejected and kept, so you can see later that you said no. Everything else goes to the Trash.`);
  words.push(fresh ? 'You get an Undo right after, and the Trash can restore it later.' : 'You get an Undo right after.');
  return words.join(' ');
}

/** Said after saying no. `titles` are the items that were said no to, not all that were asked. */
export const saidNoMessage = (titles: string[]) => (titles.length === 1 ? `Said no to “${titles[0]}”` : `Said no to ${titles.length} items`);

const named = (titles: string[]) => {
  const q = titles.map((t) => `“${t}”`);
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : q[0];
};

/**
 * Said when Undo did not bring everything back: which items, and what to do next. `trashed` went to the Trash;
 * `rejected` are features, which are only marked Rejected and so are not in the Trash; `edits` had only their edit
 * turned down, whose text their page keeps. Empty when nothing failed.
 */
export function undoProblem(trashed: string[], rejected: string[], edits: string[] = []): string {
  const all = [...trashed, ...rejected, ...edits];
  if (!all.length) return '';
  // Items are named again in a step only when the two kinds need different steps.
  const these = (t: string[]) => (t.length < all.length ? named(t) : t.length === 1 ? 'it' : 'them');
  const steps: string[] = [];
  if (trashed.length) steps.push(`restore ${these(trashed)} from the Trash`);
  if (rejected.length) steps.push(`open ${these(rejected)} in Features and change the status back from Rejected`);
  if (edits.length) steps.push(`open ${these(edits)} and copy the text back from “${TURNED_DOWN_HEADING}”`);
  return `Could not bring back ${named(all)}. Check your connection, then ${steps.join(', and ')}.`;
}

/**
 * One item that "No" left unchanged. `status` is the HTTP status (0 when the planner could not be reached), `reason` the
 * planner's own words ('' when it gave none) and `usedBy` the names of items that point to this one.
 */
export type NoFailure = { title: string; status: number; reason: string; usedBy?: string[] };

/**
 * Said when "No" did not work: which items, and what to do next. Only a lost connection or a failing server is answered
 * with "press No again"; a refusal gives its own reason, because pressing again would be refused again. No final full
 * stop, because Needs you joins its messages with one. Empty when nothing failed.
 */
export function noFailedMessage(failed: NoFailure[]): string {
  const messages: string[] = [];
  const retry: string[] = [];
  for (const f of failed) {
    const item = named([f.title]);
    const refused = f.status >= 400 && f.status < 500;
    if (f.status === 404) messages.push(`${item} is not here any more, so there was nothing to say no to. If you want it back, look in the Trash`);
    else if (refused && f.usedBy?.length) {
      const more = f.usedBy.length - 3;
      const users = more > 0 ? `${f.usedBy.slice(0, 3).map((t) => `“${t}”`).join(', ')} and ${more} more` : named(f.usedBy);
      messages.push(`Did not say no to ${item}, because it is still used by ${users}. Open ${f.usedBy.length === 1 ? 'that item' : 'those items'} and remove the link to ${item}, then press ✕ No again`);
    } else if (refused && f.reason) messages.push(`Did not say no to ${item}. ${f.reason.replace(/\.+$/, '')}`);
    else retry.push(f.title);
  }
  if (retry.length) messages.push(`Did not say no to ${named(retry)}. Check your connection, then press ✕ No again`);
  return messages.join('. ');
}
