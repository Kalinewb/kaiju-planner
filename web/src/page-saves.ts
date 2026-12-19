// The designer and the QA checklists save quietly, without reading every list again. So each change is
// kept here until the server has it, together with the server's answer: switching pages or checklists can
// then never bring back old values, and a change that could not be saved is not lost.
// A design page can also be changed somewhere else (another tab, Claude Code) while it is open here. The
// designer says which versions it has read (`seen`); a change is then only saved onto the version it was
// made on, and one that would write over a newer version is held until you save it as a copy.
// A QA checklist is saved the same way, but its checks are joined with a newer list instead of being held (see
// qa-merge.ts), and only a save of the checks is conditional: a name or notes are saved as typed.
// When the page is left or hidden, every QA change the planner has not answered yet is also held on this device (see
// qa-kept.ts) until it does, and sent the next time Kaiju opens if it never arrived. That late send never writes over a
// name or notes changed in the meantime, and is dropped without a word if the planner already has it.
import type { Entity } from '../../shared/schema.ts';
import { mergeChecks } from '../../shared/qa-merge.ts';
import { api } from './api.ts';
import { qaKept } from './qa-kept.ts';
import type { Kept, KeptEdit } from './qa-kept.ts';
import { toast } from './toast.tsx';

type Data = Record<string, string>;
export type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';
type Body = { data: Data; if_updated_at?: string };
interface PageSave {
  edits: Data;                      // what the server does not have yet
  timer?: ReturnType<typeof setTimeout>;
  sending: Promise<void> | null;
  error: string;                    // why the last try failed; empty after a try that worked
  base?: Entity;                    // the newest saved version known here, which `edits` are made on
  saved: boolean;                   // the server has taken a change since the pages were last read afresh
  checked: boolean;                 // seen by the designer, so a newer version must not be written over
  other?: Entity | 'deleted';       // what happened elsewhere, while that stops `edits` from being saved
  tried: Data[];                    // sent without a good answer, so the server may have them all the same
  keeping: boolean;                 // a copy is being made of this version
  reloads: number;                  // goes up when the screen must read the page again
  merged: number;                   // goes up when a newer version was joined with a change waiting here
  flying?: Body;                    // the request on its way, until it is answered
  kept: boolean;                    // held on this device too, until the planner has it
  late: boolean;                    // left over from an earlier visit, so no value is written over a newer one
}
const fresh = (): PageSave => ({ edits: {}, sending: null, error: '', saved: false, checked: false, tried: [], keeping: false, reloads: 0, merged: 0, kept: false, late: false });
interface Options {
  /** Only a save that includes one of these is made conditional on the version it was made on. The rest are saved as typed. Default: every save is. */
  guarded?: string[];
  /** Joins a guarded value changed here and elsewhere. Returns nothing when it cannot, which holds the change instead. */
  merge?: (key: string, base: string, mine: string, theirs: string) => string | undefined;
  /** Whether a name changed elsewhere needs the screen to read the page again (the designer shows names live). */
  readName?: boolean;
  /** Where a change is held while it may not reach the planner before the page closes. Default: nowhere. */
  kept?: Kept;
}

/** What a refused save says about the page: it was changed (here is the newer one) or deleted elsewhere. */
function elsewhere(x: unknown): Entity | 'deleted' | undefined {
  const { status, body } = x as { status?: number; body?: { error?: string; code?: string; changed?: boolean; entity?: Entity } };
  // An older planner answers with the words alone, a newer one also sends code "not_found".
  if (status === 404 && (body?.code === 'not_found' || body?.error === 'Not found')) return 'deleted';
  return status === 409 && body?.changed ? body.entity : undefined;
}

/** Said when a save fails while the designer is not on screen. */
export const UNSEEN = 'A change to a design page is not saved yet. Keep this tab open, go back to that component’s Design tab and press “Try again”.';
export const notSaved = (title: string, why: string) => `Your latest change to the page “${title || 'Untitled'}” is not saved yet. Keep this tab open and press “Try again”. What went wrong: ${why}`;
export const CHANGED_UNSEEN = 'A design page was changed somewhere else, so your latest change to it is not saved. Keep this tab open, go to a Design tab in this project and press “Save mine as a copy”.';
export const changedElsewhere = (title: string, deleted: boolean) => deleted
  ? `The page “${title || 'Untitled'}” was deleted somewhere else while you had it open, so your latest change is not saved. Keep this tab open and press “Save mine as a copy” to keep your version.`
  : `The page “${title || 'Untitled'}” was changed somewhere else (another tab, or Claude Code) while you had it open. Your latest change is not saved, so nothing was written over. Keep this tab open and press “Save mine as a copy” to keep both versions.`;
export const QA_UNSEEN = 'A change to a test checklist is not saved yet. Keep this tab open, go back to that checklist on the Test checklists page and press “Try again”.';
export const QA_CHANGED_UNSEEN = 'A test checklist was deleted or changed somewhere else, so your latest change to it is not saved. Keep this tab open, go back to the Test checklists page and press “Save as a new checklist”.';
export const qaChangedElsewhere = (title: string, deleted: boolean) => deleted
  ? `The checklist “${title || 'Untitled'}” was deleted somewhere else (another tab, or Claude Code). What you typed is still here, but it is not saved. Press “Save as a new checklist” to keep it, or restore the original from the Trash.`
  : `The checklist “${title || 'Untitled'}” was changed somewhere else (another tab, or Claude Code), and those changes could not be joined with yours. Nothing was written over. Your latest change is not saved: press “Save as a new checklist” to keep your version.`;
export const qaNotSaved = (title: string, why: string) => `Your latest change to the checklist “${title || 'Untitled'}” is not saved yet. Keep this tab open and press “Try again”. What went wrong: ${why}`;

export function createPageSaves(send: (id: string, body: Body) => Promise<Entity>, unseen: (changedElsewhere: boolean) => void = () => {}, { guarded, merge, readName = false, kept }: Options = {}) {
  const pages = new Map<string, PageSave>();
  const subs = new Map<() => void, string | undefined>(); // with the one record each shows, if only one
  let version = 0;
  const unsent = (p: PageSave) => Object.keys(p.edits).length > 0;
  /**
   * Brings the copy on this device up to date, and removes it once nothing is waiting. `base` is only ever a version the
   * planner answered with or was read from it, never one on its way, so a late send is checked against what it really has.
   */
  const hold = (id: string, p: PageSave) => {
    // What was sent without an answer goes too: the planner may have it, and on the next open finding it there must
    // read as this device's own earlier change, not one made elsewhere (see `differs`).
    const sent = [...p.tried, ...(p.flying ? [p.flying.data] : [])];
    if (unsent(p) && p.base) { kept?.put(id, { base: p.base, edits: p.edits, sent }); return; }
    kept?.drop(id); p.kept = false;
  };
  const changed = () => {
    pages.forEach((p, id) => { if (p.kept) hold(id, p); });
    version++; subs.forEach((_shown, f) => f());
  };
  const forget = (id: string) => { if (pages.get(id)?.kept) kept?.drop(id); pages.delete(id); };
  const isGuarded = (p: PageSave, k: string) => !guarded || p.late || guarded.includes(k);

  const announce = (id: string, changedElsewhere: boolean) => { if (![...subs.values()].some((shown) => !shown || shown === id)) unseen(changedElsewhere); };

  /** Whether a waiting change to `k` differs from what `newer` holds, and from the version it was made on, in a way that is not its own earlier try. */
  const differs = (p: PageSave, k: string, newer: Entity) => {
    const theirs = newer.data[k] ?? '';
    return theirs !== (p.base?.data[k] ?? '') && theirs !== p.edits[k] && !p.tried.some((d) => d[k] === theirs);
  };
  const joined = (p: PageSave, k: string, newer: Entity) => merge?.(k, p.base?.data[k] ?? '', p.edits[k], newer.data[k] ?? '');
  /** Whether saving what is waiting would write over something in `newer` that was never on screen here. */
  const clashes = (p: PageSave, newer: Entity) => Object.keys(p.edits).some((k) => isGuarded(p, k) && differs(p, k, newer) && joined(p, k, newer) === undefined);
  /**
   * Takes a newer saved version as the one to work on. A value changed in it that is also waiting here is joined with
   * it where there is a way to (see `merge`). A value changed in it that is not waiting here must be read again, except
   * the name, which the designer shows live. `sent` are the values this very version is the answer to.
   */
  function adopt(p: PageSave, newer: Entity, sent: Data = {}) {
    let reload = false;
    for (const k of Object.keys({ ...p.base?.data, ...newer.data })) {
      const theirs = newer.data[k] ?? '';
      if (k in sent || theirs === (p.base?.data[k] ?? '')) continue;
      if (!(k in p.edits)) { if (k !== 'name' || readName) reload = true; continue; }
      const mine = isGuarded(p, k) && differs(p, k, newer) ? joined(p, k, newer) : undefined;
      if (mine !== undefined) { p.edits[k] = mine; p.merged++; reload = true; }
    }
    if (reload) p.reloads++;
    p.base = newer;
  }

  // One request at a time for each page, so an older value can never arrive after a newer one.
  async function run(id: string, p: PageSave) {
    while (unsent(p)) {
      const data = { ...p.edits };
      try {
        const conditional = p.checked && p.base && Object.keys(data).some((k) => isGuarded(p, k));
        p.flying = conditional ? { data, if_updated_at: p.base!.updated_at } : { data };
        const answer = await send(id, p.flying);
        p.flying = undefined;
        // A save that was not conditional can answer with changes made elsewhere meanwhile: they are not on screen yet.
        if (guarded && p.base) adopt(p, answer, data); else p.base = answer;
        p.saved = true; p.error = ''; p.tried = [];
        for (const [k, v] of Object.entries(data)) if (p.edits[k] === v) delete p.edits[k];
        if (!unsent(p)) p.late = false;
      } catch (x) {
        p.flying = undefined;
        const other = p.checked ? elsewhere(x) : undefined;
        // A change left from an earlier visit may have reached the planner after all, just as the page closed. What it
        // already has is not sent again; when that is everything, the change is done, and nothing is said.
        if (other && other !== 'deleted' && p.late) {
          for (const [k, v] of Object.entries(p.edits)) if ((other.data[k] ?? '') === v) delete p.edits[k];
          if (!unsent(p)) { adopt(p, other, data); p.late = false; p.error = ''; p.tried = []; break; }
        }
        if (other && (other === 'deleted' || clashes(p, other))) {
          p.other = other; p.error = '';
          announce(id, true);
          break;
        }
        // Changed elsewhere, but not in what is being saved here: save again, onto the newer version.
        if (other) { adopt(p, other); changed(); continue; }
        p.tried.push(data);
        p.error = (x as Error).message;
        announce(id, false);
        break;
      }
      changed();
    }
    p.flying = undefined;
    p.sending = null;
    changed();
  }
  /** Sends what is waiting for a page now. Also what "Try again" does. */
  function flush(id: string) {
    const p = pages.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.sending && !p.keeping && !p.other && unsent(p)) { p.sending = run(id, p); changed(); }
  }
  /** Compares a page just read from the server with what is being worked on here. */
  function compare(p: PageSave, page: Entity) {
    if (!p.base) { p.base = page; return; }
    if (p.sending || p.keeping) return; // what is on its way, a save or a copy, settles this first
    const held = p.other === 'deleted' ? undefined : p.other;
    const latest = held && held.updated_at > page.updated_at ? held : page;
    const newer = latest.updated_at > p.base.updated_at;
    if (!p.other && !newer) return;
    if (newer && unsent(p) && clashes(p, latest)) {
      if (held?.updated_at === latest.updated_at) return;
      clearTimeout(p.timer);
      p.other = latest; p.error = '';
      changed();
      return;
    }
    const wasHeld = !!p.other;
    delete p.other;
    if (newer) adopt(p, latest);
    changed();
    if (wasHeld) flush(page.id);
  }

  return {
    /** Keeps a change and saves it, after `wait` milliseconds without another one (for dragging and typing). */
    save(id: string, { data }: { data: Data }, wait = 0) {
      let p = pages.get(id);
      if (!p) pages.set(id, p = fresh());
      Object.assign(p.edits, data);
      clearTimeout(p.timer);
      if (wait) { p.timer = setTimeout(() => flush(id), wait); changed(); } else { flush(id); changed(); }
    },
    flush,
    /** Takes back a change that is still waiting (a name emptied before its turn to be sent). One already on its way cannot be called back. */
    unsave(id: string, key: string) {
      const p = pages.get(id);
      if (!p || !(key in p.edits)) return;
      delete p.edits[key];
      if (!unsent(p)) clearTimeout(p.timer);
      changed();
    },
    /** Sends what is waiting and says whether the server now has everything. */
    async finish(id: string) {
      flush(id);
      const p = pages.get(id);
      await p?.sending;
      return !p || !unsent(p);
    },
    /** Takes in every page of a project, as just read from the server. */
    seen(projectId: string, list: Entity[]) {
      for (const page of list) {
        let p = pages.get(page.id);
        if (!p) pages.set(page.id, p = fresh());
        p.checked = true;
        compare(p, page);
      }
      const there = new Set(list.map((page) => page.id));
      for (const [id, p] of pages) {
        if (there.has(id) || p.base?.project_id !== projectId || !p.checked || p.sending || p.other === 'deleted' || !unsent(p)) continue;
        clearTimeout(p.timer);
        p.other = 'deleted'; p.error = '';
        changed();
      }
    },
    /** The pages of a project whose latest change is held because of what happened to them elsewhere. */
    held(projectId: string) {
      return [...pages].flatMap(([id, p]) => p.other && p.base?.project_id === projectId
        ? [{ id, title: p.edits.name ?? p.base.title, deleted: p.other === 'deleted' }] : []);
    },
    /**
     * Saves the version held here as a new page, made by `make`, so that neither version is lost. The page it
     * came from then shows what was saved elsewhere. Returns the new page, or nothing if it could not be made.
     */
    async keepCopy(id: string, make: (data: Data) => Promise<Entity>): Promise<Entity | undefined> {
      const p = pages.get(id);
      if (!p?.other || !p.base || p.keeping) return;
      const mine = { ...p.edits };
      const data = { ...p.base.data, ...mine };
      p.keeping = true; p.error = '';
      changed();
      try {
        const copy = await make({ ...data, name: `${data.name || 'Untitled'} (my version)` });
        // Anything changed while the copy was being made belongs to the copy too.
        const since = Object.fromEntries(Object.entries(p.edits).filter(([k, v]) => mine[k] !== v));
        const other = p.other;
        p.edits = {}; p.tried = []; delete p.other;
        if (!other || other === 'deleted') forget(id); else { p.base = other; p.reloads++; }
        pages.set(copy.id, { ...fresh(), checked: true, base: copy, edits: since });
        flush(copy.id);
        return copy;
      } catch (x) {
        p.error = (x as Error).message;
      } finally {
        p.keeping = false;
        changed();
      }
    },
    /**
     * Takes in a version the planner answered with outside these saves (a run saved, a component chosen), or refused to
     * overwrite and showed instead. `sent` names what that change itself set: the rest was changed elsewhere, and the
     * screen reads it again, joined with any change still waiting here.
     */
    learn(id: string, answer: Entity, sent: string[] = []) {
      const p = pages.get(id);
      if (!p?.base) { pages.set(id, { ...(p ?? fresh()), checked: true, base: answer }); changed(); return; }
      if (answer.updated_at >= p.base.updated_at) adopt(p, answer, Object.fromEntries(sent.map((k) => [k, ''])));
      changed();
    },
    /** The version a conditional save would be made on, to send with a change made outside these saves. */
    stamp: (id: string) => { const p = pages.get(id); return p?.checked ? p.base?.updated_at : undefined; },
    /** Lets go of everything waiting for a page, once it has been kept some other way. */
    discard(id: string) {
      const p = pages.get(id);
      if (!p || p.sending || p.keeping) return;
      clearTimeout(p.timer);
      forget(id);
      changed();
    },
    /** Drops a change the server refuses, but keeps what is known of the page, so that a newer version still loads. */
    giveUp(id: string) {
      const p = pages.get(id);
      if (!p || p.sending) return;
      p.edits = {}; p.tried = []; p.error = ''; p.late = false;
      changed();
    },
    /** The page as it was last known here, with its waiting changes: for showing a page the list no longer has. */
    known(id: string): Entity | undefined { const p = pages.get(id); return p?.base && this.current(p.base); },
    /** Whether the page was found deleted while a change to it was waiting. */
    deleted: (id: string) => pages.get(id)?.other === 'deleted',
    /** A page from the list, brought up to date with what was changed here since the list was read. */
    current(page: Entity): Entity {
      const p = pages.get(page.id);
      if (!p) return page;
      const newest = p.base && p.base.updated_at >= page.updated_at ? p.base : page;
      if (!unsent(p)) return newest;
      // Waiting changes are shown on the version they were made on, until `seen` has compared a newer one.
      const data = { ...(p.checked && p.base ? p.base : newest).data, ...p.edits };
      return { ...newest, title: data.name ?? newest.title, data };
    },
    state(id: string): SaveState {
      const p = pages.get(id);
      if (!p) return 'idle';
      return p.other ? 'conflict' : p.error ? 'error' : unsent(p) ? 'saving' : p.saved ? 'saved' : 'idle';
    },
    error: (id: string) => pages.get(id)?.error ?? '',
    busy: (id: string) => !!pages.get(id)?.sending || !!pages.get(id)?.keeping,
    reloads: (id: string) => pages.get(id)?.reloads ?? 0,
    /** How many times a newer version was joined with a waiting change. */
    merged: (id: string) => pages.get(id)?.merged ?? 0,
    /** For when the pages are about to be read afresh: earlier answers must not hide what is read (after an import, say). */
    forgetAnswers() {
      for (const [id, p] of pages) {
        p.saved = false;
        if (!p.checked) delete p.base; // a design page keeps it: it says which version the unsaved change is for
        if (!unsent(p) && !p.sending) pages.delete(id);
      }
    },
    /**
     * For when the page is left or hidden: sends what is waiting, then holds on this device every change the planner has
     * not answered yet, whatever its size and whether it is waiting, on its way, being tried again or failed. Each copy
     * is brought up to date or removed as soon as the planner answers (see `changed`), so none stays once all is answered.
     */
    keep() {
      for (const [id, p] of pages) {
        flush(id);
        if (!kept || !unsent(p) || !p.base) continue;
        p.kept = true;
        hold(id, p);
      }
    },
    /** Sends a change an earlier visit could not. Says no if a change to this record is already waiting here. */
    restore(id: string, { base, edits, sent = [] }: KeptEdit) {
      const there = pages.get(id);
      if (there && unsent(there)) return false;
      pages.set(id, { ...fresh(), checked: true, late: true, kept: !!kept, base, edits: { ...edits }, tried: sent.map((d) => ({ ...d })) });
      flush(id);
      return true;
    },
    /** Whether closing the tab now would lose a change (see warnBeforeUnload in unsaved.ts). */
    mustAsk: () => [...pages.values()].some(unsent),
    version: () => version,
    /** `shows` names the one record on screen; without it, a failure of any record counts as seen. */
    subscribe(f: () => void, shows?: string) { subs.set(f, shows); return () => { subs.delete(f); }; },
  };
}

const quietly = (id: string, body: Body) => api.update(id, body, true);
export const pageSaves = createPageSaves(quietly, (changedElsewhere) => { toast(changedElsewhere ? CHANGED_UNSEEN : UNSEEN, { tone: 'bad', ms: 15000 }); });
// Only a save of the checks is made conditional: a newer list of checks (Claude added some) is joined with the one
// on screen, never written over. A name or notes are saved as typed, as before.
export const qaSaves = createPageSaves(quietly, (changedElsewhere) => { toast(changedElsewhere ? QA_CHANGED_UNSEEN : QA_UNSEEN, { tone: 'bad', ms: 15000 }); },
  { guarded: ['items'], merge: (key, base, mine, theirs) => (key === 'items' ? mergeChecks(base, mine, theirs) : undefined), readName: true, kept: qaKept });

/** Sends the QA changes earlier visits left on this device. Each copy goes once the planner, or this tab's own copy, has it. */
export function restoreQa(saves: Pick<typeof qaSaves, 'restore'> = qaSaves, from = qaKept) {
  for (const { key, id, base, edits, sent } of from.others()) {
    // The new copy is written before the old one goes. If it could not be written, the old one stays.
    if (saves.restore(id, { base, edits, sent: Array.isArray(sent) ? sent.filter((d) => d && typeof d === 'object') : [] }) && from.has(id)) from.remove(key);
  }
}

interface Leavable { addEventListener(type: string, f: () => void): void; removeEventListener(type: string, f: () => void): void }
/** Sends, then holds on this device, the QA changes not yet answered when the page is closed, put away or hidden. Returns how to stop. */
export function keepWhenLeft(tab: Leavable, doc: Leavable & { visibilityState?: string }, saves: Pick<typeof qaSaves, 'keep'> = qaSaves) {
  const keep = () => saves.keep();
  const hidden = () => { if (doc.visibilityState !== 'visible') keep(); };
  tab.addEventListener('beforeunload', keep); tab.addEventListener('pagehide', keep); doc.addEventListener('visibilitychange', hidden);
  return () => { tab.removeEventListener('beforeunload', keep); tab.removeEventListener('pagehide', keep); doc.removeEventListener('visibilitychange', hidden); };
}
