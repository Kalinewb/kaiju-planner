// Ideas written while the planner could not be reached, kept on this device until the person adds them.
// Pure: storage and clock can be passed in. A call that fails says so and changes nothing.
import type { QuickKind } from './quickadd.tsx';
import { DETAILS_FIELD } from '../../shared/shared-words.ts';
import { clearShare } from './share-slot.ts';

export interface HeldNote {
  id: string; text: string; kind: QuickKind;
  project_id?: string; project_title?: string; part_id?: string; part_title?: string;
  /** More words that belong with the name (from something shared from another app), kept word for word. Older notes have none. */
  details?: string;
  /** When it was written, and when adding it was last tried (ISO dates). */
  at: string; tried?: string;
}
export type NewNote = Omit<HeldNote, 'id' | 'at'>;
type NoteStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Clock = () => number;

const NOTES = 'kaiju-held-notes';
const REMOVED = 'kaiju-held-notes-removed';
const SWITCH = 'kaiju-offline-notes-on';
/** The most the name and the details may be together. */
const MAX_TEXT = 2000;
const MAX_NOTES = 50;
/** A planner's clock and this device's clock may differ by this much. */
const CLOCK_SLACK = 10 * 60_000;

const KINDS: readonly string[] = ['feature', 'issue', 'task'] satisfies QuickKind[];
const OPTIONAL = ['project_id', 'project_title', 'part_id', 'part_title', 'details', 'tried'] as const;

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

const watchers = new Set<() => void>();
const changed = () => watchers.forEach((f) => f());

/** Calls `f` when the kept notes change, here or in another tab. Returns a stop function. */
export function watchNotes(f: () => void): () => void {
  const other = (e: StorageEvent) => { if (e.key === NOTES || e.key === null) f(); };
  watchers.add(f); window.addEventListener('storage', other);
  return () => { watchers.delete(f); window.removeEventListener('storage', other); };
}

/** The stored list as text: it differs exactly when the notes do, so a screen knows when to read them again. */
export function notesStamp(storage?: Pick<Storage, 'getItem'>): string {
  try { return (storage ?? localStorage).getItem(NOTES) ?? ''; } catch { return ''; }
}

/** Reads the list, changes it and writes it back. `change` returns null to leave it alone. */
function update<T>(storage: NoteStorage | undefined, change: (notes: HeldNote[]) => { notes: HeldNote[]; result: T } | null): T | null {
  try {
    const s = storage ?? localStorage;
    const found = load(s, NOTES);
    const next = found.damaged ? null : change(found.notes);
    if (!next) return null;
    save(s, NOTES, next.notes);
    changed();
    return next.result;
  } catch { return null; }
}

let counter = 0;

/** Keeps the text exactly as typed. A refusal carries the words to show. */
export function addNote(input: NewNote, storage?: NoteStorage, now: Clock = Date.now): { ok: true; note: HeldNote } | { ok: false; message: string } {
  if (!input.text.trim()) return { ok: false, message: 'There is nothing to keep: the box is empty.' };
  if (input.text.length + (input.details?.length ?? 0) > MAX_TEXT) return { ok: false, message: 'This is too long to keep here (more than 2,000 characters). Shorten it, or copy it somewhere else.' };
  const time = now();
  // No crypto.randomUUID: it is missing on plain http.
  const id = `${time.toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // Details of only spaces or line breaks are no details: kept, they would make a later send look as if it had lost them.
  const { details, ...rest } = input;
  const note: HeldNote = { ...rest, ...(details?.trim() ? { details } : {}), id, at: new Date(time).toISOString() };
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
    clearShare(s); // words shared from another app are on this device too: the next person must not read them
    const kept = load(s, NOTES);
    if (kept.damaged) return { ok: false, count: 0 };
    if (!kept.notes.length) return { ok: true, count: 0 };
    const before = load(t, REMOVED);
    save(t, REMOVED, joined(before.notes, kept.notes));
    try { s.removeItem(NOTES); } catch (err) {
      if (before.raw === null) t.removeItem(REMOVED); else t.setItem(REMOVED, before.raw);
      throw err;
    }
    changed();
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
    changed();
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
  return addedBefore(note, prevTried, records).length > 0;
}

/** The records an earlier try may have added: same kind and name, made since that try (with the clocks' slack). */
function addedBefore<R extends { kind: string; title: string; created_at: string }>(note: Pick<HeldNote, 'kind' | 'text'>, prevTried: string | undefined, records: readonly R[]): R[] {
  if (!prevTried) return [];
  const since = Date.parse(prevTried) - CLOCK_SLACK;
  return records.filter((r) => r.kind === note.kind && r.title.trim() === note.text.trim() && Date.parse(r.created_at) >= since);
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

/** The project a note starts on: its own while that exists, otherwise the only one, otherwise none ('') to be chosen. */
export function defaultProject(note: Pick<HeldNote, 'project_id'>, projects: readonly { id: string }[]): string {
  if (projects.some((p) => p.id === note.project_id)) return note.project_id!;
  return projects.length === 1 ? projects[0].id : '';
}

export interface SendDeps {
  /** The chosen project's name, for the message. */
  projectTitle: string;
  markTried(id: string): unknown;
  /** `data` is read only for a note with details, to see whether an earlier try's record holds them. */
  list(projectId: string, kind: string): Promise<readonly { id: string; kind: string; title: string; created_at: string; data?: Record<string, unknown> }[]>;
  /** `details` is passed only when the note has some. It gives back the record that was saved, when it can. */
  create(projectId: string, kind: QuickKind, title: string, partId: string, details?: string): Promise<unknown>;
  remove(id: string): { ok: boolean };
}
/** `message` is shown as it is. With `ok` false, the note is still kept. */
export interface Sent { ok: boolean; message: string }

/** Whether a saved record holds the details in the field its kind keeps them in. */
function hasDetails(saved: unknown, kind: QuickKind, details: string): boolean {
  const data = (saved as { data?: Record<string, unknown> } | null | undefined)?.data;
  const field = data?.[DETAILS_FIELD[kind]];
  return typeof field === 'string' && field.includes(details.trim());
}

/** Adds one note to a project. It leaves the device only once the planner has it. */
export async function sendNote(note: HeldNote, projectId: string, kind: QuickKind, deps: SendDeps): Promise<Sent> {
  const prev = note.tried;
  // Details of only spaces or line breaks are no details (createQuick leaves them out too).
  const details = note.details?.trim() ? note.details : '';
  const done = (message: string): Sent => ({ ok: true, message: deps.remove(note.id).ok ? message : `${message} This device could not remove its copy, so press Remove on it.` });
  try {
    if (prev) {
      const earlier = addedBefore({ kind, text: note.text }, prev, await deps.list(projectId, kind));
      if (earlier.length) {
        // An earlier try that saved the name but not the details must not let this one remove the only copy of them.
        if (details && !earlier.some((r) => hasDetails(r, kind, details))) return { ok: false, message: `Already in ${deps.projectTitle}, but the details did not reach your planner. They are still kept on this device.` };
        return done(`Already in ${deps.projectTitle}, so it was not added twice.`);
      }
    }
    let partId = ''; let aside = '';
    if (note.part_id) {
      if (projectId !== note.project_id) aside = ' The component it was for is not in this project, so it was added to the whole project.';
      else if ((await deps.list(projectId, 'part')).some((p) => p.id === note.part_id)) partId = note.part_id;
      else aside = ' The component it was for is gone, so it was added to the whole project.';
    }
    // Marked only now, with nothing left to do but send: a check that fails must not move the time of the last try,
    // or the next check would miss what an earlier try added.
    deps.markTried(note.id);
    if (details) {
      // The note leaves this device only when the planner has the details too: a planner that drops them must not cost the words.
      const saved = await deps.create(projectId, kind, note.text, partId, details);
      if (!hasDetails(saved, kind, details)) return { ok: false, message: 'Not added fully: the details did not reach your planner. It is still kept on this device.' };
    } else await deps.create(projectId, kind, note.text, partId);
    return done(`Added to ${deps.projectTitle}.${aside}`);
  } catch (e) {
    return { ok: false, message: `Not added. ${(e as Error).message} It is still kept on this device.` };
  }
}

/** One send at a time for each note: a second press while it runs does nothing, and gets null. */
export function oncePerNote() {
  const busy = new Set<string>();
  return async <T>(id: string, job: () => Promise<T>): Promise<T | null> => {
    if (busy.has(id)) return null;
    busy.add(id);
    try { return await job(); } finally { busy.delete(id); }
  };
}

/** One note at a time, stopping at the first that fails. A note `send` gives null for (gone, or already sending) is not counted. */
export async function addAll(ids: readonly string[], send: (id: string) => Promise<Sent | null>): Promise<{ added: number; total: number; sent: Sent[] }> {
  const sent: Sent[] = []; let added = 0; let total = ids.length;
  for (const id of ids) {
    const r = await send(id);
    if (!r) { total--; continue; }
    sent.push(r);
    if (!r.ok) break;
    added++;
  }
  return { added, total, sent };
}
