// Plans kept on this device, to read when the planner can't be reached.
// Pure: storage and clock can be passed in. Nothing here throws, and a refusal carries the words to show.
import type { PlanDocument } from './plan-document.ts';
import { COPIES, KEEPING } from './plan-keys.ts';

export interface PlanCopy { project_id: string; title: string; /** ISO date. */ saved_at: string; plan: PlanDocument }
type CopyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Clock = () => number;
export type Kept = { ok: true } | { ok: false; message: string };

const MAX_COPIES = 10;
const MAX_LENGTH = 300_000;
const MAX_AGE = 14 * 24 * 60 * 60_000;

export const NO_ROOM = 'This device has no room to keep your plans';
export const tooLong = (title: string) => `“${title}” is too long to keep on this device`;

/** Whether `x` is an object with words in every one of `keys`. */
const words = (x: unknown, ...keys: string[]): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && keys.every((k) => typeof (x as Record<string, unknown>)[k] === 'string');
const every = (x: unknown, ok: (item: unknown) => boolean) => Array.isArray(x) && x.every(ok);

/** Checked all the way down, because the reader shows a copy as it is. */
const isPlan = (p: unknown) => words(p, 'title', 'dateLine')
  && every(p.definition, (d) => words(d, 'label', 'text'))
  && every(p.groups, (g) => words(g, 'title') && typeof g.count === 'number' && every(g.rows, (r) => words(r, 'name', 'statusLine', 'description')))
  && every(p.phases, (f) => words(f, 'name', 'status') && (f.dates === undefined || typeof f.dates === 'string'));
const isCopy = (c: unknown): c is PlanCopy =>
  words(c, 'project_id', 'title', 'saved_at') && !Number.isNaN(Date.parse(c.saved_at as string)) && isPlan(c.plan);

/** Either way round, so that a copy saved while this device's clock was wrong does not stay for years. */
const tooOld = (c: PlanCopy, now: number) => Math.abs(now - Date.parse(c.saved_at)) > MAX_AGE;

/** The copies that may be shown, oldest first. `changed`: what is stored differs from them. Throws when storage is blocked. */
function load(storage: CopyStorage, now: number): { copies: PlanCopy[]; expired: number; changed: boolean } {
  const raw = storage.getItem(COPIES);
  if (raw === null) return { copies: [], expired: 0, changed: false };
  let list: unknown;
  try { list = JSON.parse(raw); } catch { /* not a list */ }
  if (!Array.isArray(list)) return { copies: [], expired: 0, changed: true };
  const whole = list.filter(isCopy);
  const copies = whole.filter((c) => !tooOld(c, now));
  return { copies, expired: whole.length - copies.length, changed: !copies.length || copies.length < list.length };
}
const save = (storage: CopyStorage, copies: PlanCopy[]) =>
  copies.length ? storage.setItem(COPIES, JSON.stringify(copies)) : storage.removeItem(COPIES);

let refusal: string | null = null;
/** Why the last save on this device was refused. Null once one works. */
export const lastRefusal = () => refusal;
const refuse = (message: string): Kept => { refusal = message; return { ok: false, message }; };
const kept = (): Kept => { refusal = null; return { ok: true }; };

/** Oldest first. Copies over 14 days old, and damaged ones, are removed from the device; `expired` counts the old ones. */
export function readCopies(storage?: CopyStorage, now: Clock = Date.now): { copies: PlanCopy[]; expired: number } {
  try {
    const s = storage ?? localStorage;
    const { copies, expired, changed } = load(s, now());
    if (changed) try { save(s, copies); } catch { /* tried again at the next read */ }
    return { copies, expired };
  } catch { return { copies: [], expired: 0 }; }
}

/** Keeps a copy in place of the project's earlier one. A refused copy leaves the earlier ones as they were. */
export function saveCopy(copy: PlanCopy, storage?: CopyStorage, now: Clock = Date.now): Kept {
  if (JSON.stringify(copy).length > MAX_LENGTH) return refuse(tooLong(copy.title));
  try {
    const s = storage ?? localStorage;
    const others = load(s, now()).copies.filter((c) => c.project_id !== copy.project_id).slice(1 - MAX_COPIES);
    try { save(s, [...others, copy]); } catch (err) {
      if (!others.length) throw err;
      save(s, [...others.slice(1), copy]); // once more, without the oldest
    }
    return kept();
  } catch { return refuse(NO_ROOM); }
}

/** Removes the copies of projects that are not in `projectIds`. */
export function pruneCopies(projectIds: readonly string[], storage?: CopyStorage, now: Clock = Date.now): void {
  try {
    const s = storage ?? localStorage;
    const { copies } = load(s, now());
    const left = copies.filter((c) => projectIds.includes(c.project_id));
    if (left.length < copies.length) save(s, left);
  } catch { /* tried again at the next run */ }
}

/** How many plans this device keeps. It only counts and changes nothing. */
export function copyCount(storage?: CopyStorage, now: Clock = Date.now): number {
  try { return load(storage ?? localStorage, now()).copies.length; } catch { return 0; }
}

/** "Keep my plans on this device". */
export function startKeeping(storage?: CopyStorage): Kept {
  try { (storage ?? localStorage).setItem(KEEPING, '1'); return kept(); } catch { return refuse(NO_ROOM); }
}

/** "Stop keeping them": the choice and the copies go. Not ok when this device would not remove them. */
export function stopKeeping(storage?: CopyStorage): { ok: boolean } {
  try {
    const s = storage ?? localStorage;
    s.removeItem(KEEPING); s.removeItem(COPIES);
    refusal = null;
    return { ok: true };
  } catch { return { ok: false }; }
}
