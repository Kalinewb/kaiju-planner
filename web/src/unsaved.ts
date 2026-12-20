// Nothing typed is thrown away without asking. Forms say here whether they hold unsaved changes, and
// whatever would take one off the screen asks first. No React here, so it is tested without a browser.
import { holdBack } from './layers.ts';

/** A side panel, as the forms inside it know it. */
export interface Panel { close: () => void }
/** One form on screen. `panel` is the side panel it sits in, or null on a page. `discard` empties a form that stays on screen after a move.
 *  `words` replaces the usual question, for a form whose loss is not just typed text (a command shown only once).
 *  `question` replaces it too, for a form that does hold typed text but whose buttons are not the usual ones. */
export interface Form { panel: Panel | null; dirty: boolean; discard?: () => void; words?: Words; question?: Words }

export type Leaving =
  | { by: 'closing a panel'; panel: Panel }
  | { by: 'opening a page'; from: string; to: string }  // paths, without what follows "?"
  | { by: 'replacing a form'; form: Form }              // for example showing a newer version of the record
  | { by: 'leaving edit mode' }                         // the page stays, its form goes (Done on a read-first page)
  | { by: 'opening another record' }                    // in the side panel, for example one picked in Search
  | { by: 'leaving the app' };                          // closing or reloading the tab, logging out

/** The leave-or-stay rule: ask only when leaving would lose unsaved changes. */
export function mustAsk(forms: Iterable<Form>, leaving: Leaving): boolean {
  return lost(forms, leaving).length > 0;
}

/** The forms whose unsaved changes this move would lose. */
function lost(forms: Iterable<Form>, leaving: Leaving): Form[] {
  // The same page stays on screen, with everything typed on it.
  if (leaving.by === 'opening a page' && leaving.from === leaving.to) return [];
  return [...forms].filter((f) => f.dirty && (
    leaving.by === 'closing a panel' ? f.panel === leaving.panel
      : leaving.by === 'replacing a form' ? f === leaving.form
        : leaving.by === 'opening another record' ? f.panel !== null
          : true));
}

/** The question for what would be lost: a form's own words if it has them, saying so when other typed text goes too. */
function wordsFor(gone: Form[]): Words {
  const say = (f: Form) => f.words ?? f.question;
  const own = gone.map(say).find(Boolean);
  if (!own) return QUESTION;
  return gone.every((f) => say(f) === own) ? own : { ...own, body: `${own.body} Anything else you typed and have not saved is lost too.` };
}

type Values = Record<string, string | undefined>;
/** The fields that differ from what is saved. A missing field reads as empty, or as its default (a list shows its first choice). */
const changedKeys = (saved: Values, now: Values, defaults: Values = {}) =>
  Object.keys({ ...saved, ...now }).filter((k) => (saved[k] ?? defaults[k] ?? '') !== (now[k] ?? defaults[k] ?? ''));

export function hasChanges(saved: Values, now: Values, defaults: Values = {}): boolean {
  return changedKeys(saved, now, defaults).length > 0;
}

/**
 * What saving an edit sends: only what was changed in the form, so a value changed somewhere else meanwhile is not put
 * back. An emptied field is sent as '' and a cleared mark as null.
 */
export function changedFields(loaded: { data: Values; flags: Values }, now: { data: Values; flags: Values }, defaults: Values = {}) {
  return {
    data: Object.fromEntries(changedKeys(loaded.data, now.data, defaults).map((k) => [k, now.data[k] ?? ''])),
    flags: Object.fromEntries(changedKeys(loaded.flags, now.flags).map((k) => [k, now.flags[k] ?? null])),
  };
}

/**
 * A record was read again while its form was open. Fields the person had not changed take the newer value; what they
 * typed is kept. `clashed` lists the fields that were changed in both places, where saving would replace the newer one.
 */
export function rebase(saved: Values, now: Values, newer: Values, defaults: Values = {}) {
  const values: Record<string, string> = {}; const clashed: string[] = [];
  for (const k of Object.keys({ ...saved, ...now, ...newer })) {
    const read = (v: Values) => v[k] ?? defaults[k] ?? '';
    const typed = read(now) !== read(saved);
    const value = typed ? now[k] : newer[k];
    if (value !== undefined) values[k] = value;
    if (typed && read(newer) !== read(saved) && read(newer) !== read(now)) clashed.push(k);
  }
  return { values, clashed };
}

export interface Words { title: string; body: string; stay: string; leave: string }

/** The words of the question asked before leaving. */
export const QUESTION: Words = {
  title: 'Discard unsaved changes?',
  body: 'What you typed has not been saved. To keep it, choose “Keep editing”, then press the button that saves, adds or sends it, such as “Save” or “Create”. If you typed a comment, press “Add comment” first.',
  stay: 'Keep editing',
  leave: 'Discard changes',
};

/** Saving or approving a record redraws or closes its form, and a comment that was typed but not added goes with it. */
export function commentQuestion(action: 'save' | 'approve'): Words {
  const doing = action === 'save' ? 'Saving' : 'Approving';
  return {
    title: 'Your comment is not added yet',
    body: `${doing} does not add your comment. To keep it, choose “Keep editing”, press “Add comment”, then ${action} again.`,
    stay: 'Keep editing',
    leave: `Discard comment and ${action}`,
  };
}

/** New project has its own buttons: it names the one shown on the current question, and has no comments. */
export function newProjectQuestion(step: number, last: boolean, hasName: boolean): Words {
  const press = !hasName ? (step === 0 ? 'give the project a name, then press “Next”' : 'press “Back” to the first question and give the project a name')
    : last ? 'press “Finish and review”'
      : step === 0 ? 'press “Next”, then press “Save and finish later” on the next question'
        : 'press “Save and finish later”';
  return { ...QUESTION, body: `What you typed has not been saved. To keep it, choose “Keep editing”, then ${press}.` };
}

/** A form with typed text and one button that adds it (Quick add, the task boxes): the question names that button, and has no comments. */
export function addBoxQuestion(button: string): Words {
  return { ...QUESTION, body: `What you typed has not been saved. To keep it, choose “Keep editing”, then press “${button}”.` };
}

export interface Question { words: Words; leave: () => void; stay: () => void }

export function createUnsaved() {
  const forms = new Set<Form>();
  const subs = new Set<() => void>();
  let question: Question | null = null;
  const show = (q: Question | null) => { question = q; subs.forEach((f) => f()); };
  /** Shows the question. Exactly one of the two runs, once it is answered. */
  const ask = (leave: () => void, stay: () => void = () => {}, words = wordsFor([...forms].filter((f) => f.dirty))) => show({
    words,
    leave: () => { show(null); leave(); },
    stay: () => { show(null); stay(); },
  });
  return {
    add(form: Form) { forms.add(form); return () => { forms.delete(form); }; },
    mustAsk: (leaving: Leaving) => mustAsk(forms, leaving),
    ask,
    /** Runs `go` at once if nothing would be lost; otherwise only if the person chooses to discard. */
    leave(leaving: Leaving, go: () => void) { const gone = lost(forms, leaving); if (gone.length) ask(go, undefined, wordsFor(gone)); else go(); },
    /** Whether something typed is unsaved, leaving out forms with their own question (nothing was typed in those). */
    typed: () => [...forms].some((f) => f.dirty && !f.words),
    /** Runs `go` (save, or ask to approve) at once, unless that would lose a typed comment: then only if the person says so. */
    keepComment(typed: boolean, action: 'save' | 'approve', go: () => void) { if (typed) ask(go, undefined, commentQuestion(action)); else go(); },
    /**
     * After "Discard changes": closes the side panels holding them and empties the forms that would stay on screen on the
     * next address (a dialog over every page, say), so the next move does not ask about text that is gone.
     */
    closeEdited() {
      const edited = [...forms].filter((f) => f.dirty);
      for (const f of edited) { f.dirty = false; f.discard?.(); }
      for (const panel of new Set(edited.map((f) => f.panel))) panel?.close();
    },
    /** For leaving on purpose after the person has already answered, so the browser does not ask again. */
    discardAll() { forms.clear(); },
    pending: () => question,
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
}

export const unsaved = createUnsaved();

interface Place { pathname: string; search?: string }
interface Move { currentLocation: Place; nextLocation: Place; historyAction?: string }
/** A form that the part after "?" opens on the same page: ?edit=1 (edit mode) or ?try=1 (the Try it cards on Needs you). */
const formOpen = (p: Place, k: string) => new URLSearchParams(p.search ?? '').get(k) === '1';
const formGoes = (from: Place, to: Place) => ['edit', 'try'].some((k) => formOpen(from, k) && !formOpen(to, k));
/**
 * For the router: whether a link, the Back button or any other move inside the app is held back. Back is, while it has a dialog
 * to close instead; any move is, until an answer, when it would lose unsaved changes.
 */
export const blocksPage = ({ currentLocation, nextLocation, historyAction }: Move) =>
  holdBack(historyAction === 'POP') || unsaved.mustAsk(currentLocation.pathname === nextLocation.pathname && formGoes(currentLocation, nextLocation)
    ? { by: 'leaving edit mode' }
    : { by: 'opening a page', from: currentLocation.pathname, to: nextLocation.pathname });

interface UnloadTarget {
  addEventListener(type: 'beforeunload', listener: (e: BeforeUnloadEvent) => void): void;
  removeEventListener(type: 'beforeunload', listener: (e: BeforeUnloadEvent) => void): void;
}
/** Has the browser ask, in its own words, before the tab is closed or reloaded. Returns how to stop. */
export function warnBeforeUnload(target: UnloadTarget, changes: Pick<ReturnType<typeof createUnsaved>, 'mustAsk'> = unsaved): () => void {
  const warn = (e: BeforeUnloadEvent) => {
    if (!changes.mustAsk({ by: 'leaving the app' })) return;
    e.preventDefault();
    e.returnValue = ''; // older browsers need this as well
  };
  target.addEventListener('beforeunload', warn);
  return () => target.removeEventListener('beforeunload', warn);
}
