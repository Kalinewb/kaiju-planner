// Ideas written while the planner could not be reached, kept on this device until the person adds them.
// Pure: storage and clock can be passed in. A call that fails says so and changes nothing.
import type { QuickKind } from './quickadd.tsx';

export interface HeldNote {
  id: string; text: string; kind: QuickKind;
  project_id?: string; project_title?: string; part_id?: string; part_title?: string;
  /** When it was written, and when adding it was last tried (ISO dates). */
  at: string; tried?: string;
}
export type NewNote = Omit<HeldNote, 'id' | 'at'>;
type NoteStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Clock = () => number;

const NOTES = 'kaiju-held-notes';
const REMOVED = 'kaiju-held-notes-removed';
const SWITCH = 'kaiju-offline-notes-on';
const MAX_TEXT = 2000;
const MAX_NOTES = 50;
/** A planner's clock and this device's clock may differ by this much. */
const CLOCK_SLACK = 10 * 60_000;

const KINDS: readonly string[] = ['feature', 'issue', 'task'] satisfies QuickKind[];
const OPTIONAL = ['project_id', 'project_title', 'part_id', 'part_title', 'tried'] as const;

const UNREADABLE = 'Notes kept on this device could not be read. Copy your words somewhere else.';
const BLOCKED = 'This device could not keep it. Copy your words somewhere else.';

const isNote = (n: unknown): n is HeldNote => {
  if (!n || typeof n !== 'object') return false;
  const o = n as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.text === 'string' && !!o.text.trim() && typeof o.at === 'string'
    && KINDS.includes(o.kind as string) && OPTIONAL.every((k) => o[k] === undefined || typeof o[k] === 'string');
};

/** Throws when storage is blocked. `damaged` means something is stored that must not be written over. */
function load(storage: NoteStorage, key: string): { notes: HeldNote[]; damaged: boolean; raw: string | null } {
  const raw = storage.getItem(key);
  if (raw === null) return { notes: [], damaged: false, raw };
  let list: unknown;
  try { list = JSON.parse(raw); } catch { /* not a list */ }
  return Array.isArray(list) ? { notes: list.filter(isNote), damaged: false, raw } : { notes: [], damaged: true, raw };
}
const save = (storage: NoteStorage, key: string, notes: HeldNote[]) =>
  notes.length ? storage.setItem(key, JSON.stringify(notes)) : storage.removeItem(key);

export function readNotes(storage?: NoteStorage): { ok: boolean; damaged?: true; notes: HeldNote[] } {
  try {
    const { notes, damaged } = load(storage ?? localStorage, NOTES);
    return damaged ? { ok: false, damaged, notes } : { ok: true, notes };
  } catch { return { ok: false, notes: [] }; }
}

/** Reads the list, changes it and writes it back. `change` returns null to leave it alone. */
function update<T>(storage: NoteStorage | undefined, change: (notes: HeldNote[]) => { notes: HeldNote[]; result: T } | null): T | null {
  try {
    const s = storage ?? localStorage;
    const found = load(s, NOTES);
    const next = found.damaged ? null : change(found.notes);
    if (!next) return null;
    save(s, NOTES, next.notes);
    return next.result;
  } catch { return null; }
}

let counter = 0;

/** Keeps the text exactly as typed. A refusal carries the words to show. */
export function addNote(input: NewNote, storage?: NoteStorage, now: Clock = Date.now): { ok: true; note: HeldNote } | { ok: false; message: string } {
  if (!input.text.trim()) return { ok: false, message: 'There is nothing to keep: the box is empty.' };
  if (input.text.length > MAX_TEXT) return { ok: false, message: 'This is too long to keep here (more than 2,000 characters). Shorten it, or copy it somewhere else.' };
  const time = now();
  // No crypto.randomUUID: it is missing on plain http.
  const id = `${time.toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const note: HeldNote = { ...input, id, at: new Date(time).toISOString() };
  let refusal = '';
  const kept = update(storage, (notes) => {
    if (notes.length < MAX_NOTES) return { notes: [...notes, note], result: note };
    refusal = 'This device already keeps 50 notes. Add or remove one first, or copy your words somewhere else.';
    return null;
  });
  if (kept) return { ok: true, note };
  return { ok: false, message: refusal || (readNotes(storage).damaged ? UNREADABLE : BLOCKED) };
}

/** Gives back the note and where it was, so Undo can put it back. */
export function removeNote(id: string, storage?: NoteStorage): { ok: true; note: HeldNote; index: number } | { ok: false } {
  return update(storage, (notes) => {
    const index = notes.findIndex((n) => n.id === id);
    return index < 0 ? null : { notes: notes.toSpliced(index, 1), result: { ok: true as const, note: notes[index], index } };
  }) ?? { ok: false };
}

/** Undo for removeNote. It works even if the list has filled up since. */
export function restoreNote(note: HeldNote, index: number, storage?: NoteStorage): { ok: boolean } {
  return { ok: !!update(storage, (notes) => ({ notes: notes.some((n) => n.id === note.id) ? notes : notes.toSpliced(index, 0, note), result: true })) };
}

export function markTried(id: string, storage?: NoteStorage, now: Clock = Date.now): { ok: boolean } {
  return { ok: !!update(storage, (notes) => notes.some((n) => n.id === id)
    ? { notes: notes.map((n) => (n.id === id ? { ...n, tried: new Date(now()).toISOString() } : n)), result: true }
    : null) };
}

const joined = (first: HeldNote[], then: HeldNote[]) => [...first, ...then.filter((n) => !first.some((f) => f.id === n.id))];

/** "Remove them from this device": the notes move to this tab's session, where Undo can find them. */
export function forgetNotes(storage?: NoteStorage, session?: NoteStorage): { ok: boolean; count: number } {
  try {
    const s = storage ?? localStorage; const t = session ?? sessionStorage;
    const kept = load(s, NOTES);
    if (kept.damaged) return { ok: false, count: 0 };
    if (!kept.notes.length) return { ok: true, count: 0 };
    const before = load(t, REMOVED);
    save(t, REMOVED, joined(before.notes, kept.notes));
    try { s.removeItem(NOTES); } catch (err) {
      if (before.raw === null) t.removeItem(REMOVED); else t.setItem(REMOVED, before.raw);
      throw err;
    }
    return { ok: true, count: kept.notes.length };
  } catch { return { ok: false, count: 0 }; }
}

/** Undo for forgetNotes: the removed notes come back first, ahead of any written since. */
export function restoreForgotten(storage?: NoteStorage, session?: NoteStorage): { ok: boolean; count: number } {
  try {
    const s = storage ?? localStorage; const t = session ?? sessionStorage;
    const removed = load(t, REMOVED); const kept = load(s, NOTES);
    if (removed.damaged || kept.damaged) return { ok: false, count: 0 };
    if (!removed.notes.length) return { ok: true, count: 0 };
    save(s, NOTES, joined(removed.notes, kept.notes));
    try { t.removeItem(REMOVED); } catch (err) {
      if (kept.raw === null) s.removeItem(NOTES); else s.setItem(NOTES, kept.raw);
      throw err;
    }
    return { ok: true, count: removed.notes.length };
  } catch { return { ok: false, count: 0 }; }
}

/** How many notes "Remove them from this device" put aside in this tab, for Undo. 0 when none, or when it cannot be read. */
export function forgottenCount(session?: NoteStorage): number {
  try { return load(session ?? sessionStorage, REMOVED).notes.length; } catch { return 0; }
}

/** After a successful login the removed notes are gone for good: Undo is no longer offered. */
export function clearForgotten(session?: Pick<Storage, 'removeItem'>): void {
  try { (session ?? sessionStorage).removeItem(REMOVED); } catch { /* storage is blocked: the tab closing clears it */ }
}

/**
 * Whether an earlier try to add this note did reach the planner. `prevTried` is `note.tried` as it was
 * before this try; a note never tried is never taken for one already there.
 */
export function alreadyAdded(note: Pick<HeldNote, 'kind' | 'text'>, prevTried: string | undefined, records: readonly { kind: string; title: string; created_at: string }[]): boolean {
  if (!prevTried) return false;
  const since = Date.parse(prevTried) - CLOCK_SLACK;
  return records.some((r) => r.kind === note.kind && r.title.trim() === note.text.trim() && Date.parse(r.created_at) >= since);
}

/** Whether "Write ideas without a connection" was on when this device last asked the planner. */
export function deviceSwitchOn(storage?: Pick<Storage, 'getItem'>): boolean {
  try { return (storage ?? localStorage).getItem(SWITCH) === '1'; } catch { return false; }
}

/** This device's copy of the setting, so it is known while the planner cannot be reached. null: not known, so keep it. */
export function syncDeviceSwitch(on: boolean | null, storage?: Pick<Storage, 'setItem' | 'removeItem'>): void {
  if (on === null) return;
  try {
    if (on) (storage ?? localStorage).setItem(SWITCH, '1');
    else (storage ?? localStorage).removeItem(SWITCH);
  } catch { /* storage is blocked: the copy stays as it is */ }
}
