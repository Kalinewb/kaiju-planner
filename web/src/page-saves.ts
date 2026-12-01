// The designer and the QA checklists save quietly, without reading every list again. So each change is
// kept here until the server has it, together with the server's answer: switching pages or checklists can
// then never bring back old values, and a change that could not be saved is not lost.
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import { toast } from './toast.tsx';

type Data = Record<string, string>;
export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
interface PageSave {
  edits: Data;                      // what the server does not have yet
  timer?: ReturnType<typeof setTimeout>;
  sending: Promise<void> | null;
  error: string;                    // why the last try failed; empty after a try that worked
  answer?: Entity;                  // the page as the server last returned it
}

/** Said when a save fails while the designer is not on screen. */
export const UNSEEN = 'A change to a design page is not saved yet. Keep this tab open, go back to that component’s Design tab and press “Try again”.';
export const notSaved = (title: string, why: string) => `Your latest change to the page “${title || 'Untitled'}” is not saved yet. Keep this tab open and press “Try again”. What went wrong: ${why}`;
export const QA_UNSEEN = 'A change to a QA checklist is not saved yet. Keep this tab open, go back to that checklist on the QA page and press “Try again”.';
export const qaNotSaved = (title: string, why: string) => `Your latest change to the checklist “${title || 'Untitled'}” is not saved yet. Keep this tab open and press “Try again”. What went wrong: ${why}`;

export function createPageSaves(send: (id: string, body: { data: Data }) => Promise<Entity>, unseen: () => void = () => {}) {
  const pages = new Map<string, PageSave>();
  const subs = new Map<() => void, string | undefined>(); // with the one record each shows, if only one
  let version = 0;
  const changed = () => { version++; subs.forEach((_shown, f) => f()); };
  const unsent = (p: PageSave) => Object.keys(p.edits).length > 0;

  // One request at a time for each page, so an older value can never arrive after a newer one.
  async function run(id: string, p: PageSave) {
    while (unsent(p)) {
      const data = { ...p.edits };
      try {
        p.answer = await send(id, { data });
        p.error = '';
        for (const [k, v] of Object.entries(data)) if (p.edits[k] === v) delete p.edits[k];
      } catch (x) {
        p.error = (x as Error).message;
        if (![...subs.values()].some((shown) => !shown || shown === id)) unseen();
        break;
      }
      changed();
    }
    p.sending = null;
    changed();
  }
  /** Sends what is waiting for a page now. Also what "Try again" does. */
  function flush(id: string) {
    const p = pages.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.sending && unsent(p)) { p.sending = run(id, p); changed(); }
  }

  return {
    /** Keeps a change and saves it, after `wait` milliseconds without another one (for dragging and typing). */
    save(id: string, { data }: { data: Data }, wait = 0) {
      let p = pages.get(id);
      if (!p) pages.set(id, p = { edits: {}, sending: null, error: '' });
      Object.assign(p.edits, data);
      clearTimeout(p.timer);
      if (wait) { p.timer = setTimeout(() => flush(id), wait); changed(); } else { flush(id); changed(); }
    },
    flush,
    /** Sends what is waiting and says whether the server now has everything. */
    async finish(id: string) {
      flush(id);
      const p = pages.get(id);
      await p?.sending;
      return !p || !unsent(p);
    },
    /** A page from the list, brought up to date with what was changed here since the list was read. */
    current(page: Entity): Entity {
      const p = pages.get(page.id);
      if (!p) return page;
      const base = p.answer && p.answer.updated_at >= page.updated_at ? p.answer : page;
      return unsent(p) ? { ...base, data: { ...base.data, ...p.edits } } : base;
    },
    state(id: string): SaveState {
      const p = pages.get(id);
      if (!p) return 'idle';
      return p.error ? 'error' : unsent(p) ? 'saving' : p.answer ? 'saved' : 'idle';
    },
    error: (id: string) => pages.get(id)?.error ?? '',
    busy: (id: string) => !!pages.get(id)?.sending,
    /** For when the pages are about to be read afresh: earlier answers must not hide what is read (after an import, say). */
    forgetAnswers() {
      for (const [id, p] of pages) { delete p.answer; if (!unsent(p) && !p.sending) pages.delete(id); }
    },
    /** Whether closing the tab now would lose a change (see warnBeforeUnload in unsaved.ts). */
    mustAsk: () => [...pages.values()].some(unsent),
    version: () => version,
    /** `shows` names the one record on screen; without it, a failure of any record counts as seen. */
    subscribe(f: () => void, shows?: string) { subs.set(f, shows); return () => { subs.delete(f); }; },
  };
}

const quietly = (id: string, body: { data: Data }) => api.update(id, body, true);
export const pageSaves = createPageSaves(quietly, () => { toast(UNSEEN, { tone: 'bad', ms: 15000 }); });
export const qaSaves = createPageSaves(quietly, () => { toast(QA_UNSEEN, { tone: 'bad', ms: 15000 }); });
