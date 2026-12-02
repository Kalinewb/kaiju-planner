// Joins two sets of changes to one QA checklist: what was done on screen, and what was saved somewhere else
// (Claude Code, another tab) since the screen last matched the planner. Checks are matched by their id, so a check
// Claude added is kept, a check ticked here stays ticked, and neither side's list is ever sent over the other.
import { parseItems } from './qa-items.ts';
import type { QaItem } from './qa-items.ts';

/** The most checks one checklist can hold (the same limit as parseItems). */
const MOST = 300;

/** The checks in some stored text. A list with an empty check in it, as typed on screen, is still read. */
function read(json: string | undefined): QaItem[] | undefined {
  try { return parseItems(json); } catch { /* look at it more loosely below */ }
  try {
    const v: unknown = JSON.parse(json ?? '');
    if (!Array.isArray(v)) return;
    return v.filter((r): r is QaItem => typeof r?.text === 'string' && typeof r?.id === 'string').map((r) => ({ id: r.id, text: r.text, state: r.state, note: typeof r.note === 'string' ? r.note : '' }));
  } catch { return; }
}

const same = (a: QaItem, b: QaItem) => a.text === b.text && a.state === b.state && a.note === b.note;

/**
 * The checks of `base` (the version both sides started from) with `mine` (on screen) and `theirs` (saved elsewhere)
 * both applied, as stored text. Order is the one on screen. For one check, a part changed here wins, and a part
 * changed only elsewhere is taken. A check removed here stays removed unless it was changed elsewhere; a check
 * removed elsewhere stays removed unless it was changed here. Returns nothing when the lists cannot be read or
 * would be too long, so that the caller can say so instead of guessing.
 */
export function mergeChecks(base: string | undefined, mine: string | undefined, theirs: string | undefined): string | undefined {
  const b = read(base), m = read(mine), t = read(theirs);
  if (!b || !m || !t) return;
  const was = new Map(b.map((i) => [i.id, i])), there = new Map(t.map((i) => [i.id, i]));
  const out: QaItem[] = [];
  for (const mine1 of m) {
    const old = was.get(mine1.id), now = there.get(mine1.id);
    if (!old) out.push(mine1); // added here
    else if (!now) { if (!same(old, mine1)) out.push(mine1); } // removed elsewhere, but changed here
    else out.push({ id: mine1.id, text: mine1.text !== old.text ? mine1.text : now.text, state: mine1.state !== old.state ? mine1.state : now.state, note: mine1.note !== old.note ? mine1.note : now.note });
  }
  // What is only in the other list goes after the check that came before it there.
  let after = -1;
  for (const other of t) {
    const at = out.findIndex((i) => i.id === other.id);
    if (at >= 0) { after = at; continue; }
    const old = was.get(other.id);
    if (old && same(old, other)) continue; // removed here, and not touched elsewhere
    out.splice(++after, 0, other);
  }
  return out.length > MOST ? undefined : JSON.stringify(out);
}
