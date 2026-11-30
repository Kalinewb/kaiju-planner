// Nothing typed is thrown away without asking. Forms say here whether they hold unsaved changes, and
// whatever would take one off the screen asks first. No React here, so it is tested without a browser.

/** A side panel, as the forms inside it know it. */
export interface Panel { close: () => void }
/** One form on screen. `panel` is the side panel it sits in, or null on a page. */
export interface Form { panel: Panel | null; dirty: boolean }

export type Leaving =
  | { by: 'closing a panel'; panel: Panel }
  | { by: 'opening a page'; from: string; to: string }  // paths, without what follows "?"
  | { by: 'replacing a form'; form: Form }              // for example a status change, which reads the record again
  | { by: 'leaving the app' };                          // closing or reloading the tab, logging out

/** The leave-or-stay rule: ask only when leaving would lose unsaved changes. */
export function mustAsk(forms: Iterable<Form>, leaving: Leaving): boolean {
  // The same page stays on screen, with everything typed on it.
  if (leaving.by === 'opening a page' && leaving.from === leaving.to) return false;
  return [...forms].some((f) => f.dirty && (
    leaving.by === 'closing a panel' ? f.panel === leaving.panel
      : leaving.by === 'replacing a form' ? f === leaving.form
        : true));
}

type Values = Record<string, string | undefined>;
/** Whether any field differs from what is saved. A missing field reads as empty, or as its default (a list shows its first choice). */
export function hasChanges(saved: Values, now: Values, defaults: Values = {}): boolean {
  return Object.keys({ ...saved, ...now }).some((k) => (saved[k] ?? defaults[k] ?? '') !== (now[k] ?? defaults[k] ?? ''));
}

/** The words of the question. */
export const QUESTION = {
  title: 'Discard unsaved changes?',
  body: 'What you typed has not been saved. To keep it, choose “Keep editing”, then press Save, Create or Add comment.',
  stay: 'Keep editing',
  leave: 'Discard changes',
};

export interface Question { leave: () => void; stay: () => void }

export function createUnsaved() {
  const forms = new Set<Form>();
  const subs = new Set<() => void>();
  let question: Question | null = null;
  const show = (q: Question | null) => { question = q; subs.forEach((f) => f()); };
  /** Shows the question. Exactly one of the two runs, once it is answered. */
  const ask = (leave: () => void, stay: () => void = () => {}) => show({
    leave: () => { show(null); leave(); },
    stay: () => { show(null); stay(); },
  });
  return {
    add(form: Form) { forms.add(form); return () => { forms.delete(form); }; },
    mustAsk: (leaving: Leaving) => mustAsk(forms, leaving),
    ask,
    /** Runs `go` at once if nothing would be lost; otherwise only if the person chooses to discard. */
    leave(leaving: Leaving, go: () => void) { if (mustAsk(forms, leaving)) ask(go); else go(); },
    /** Closes the side panels holding changes that are being discarded: some pages would keep them open on the next address. */
    closeEdited() { for (const panel of new Set([...forms].filter((f) => f.dirty).map((f) => f.panel))) panel?.close(); },
    /** For leaving on purpose after the person has already answered, so the browser does not ask again. */
    discardAll() { forms.clear(); },
    pending: () => question,
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
}

export const unsaved = createUnsaved();

interface Move { currentLocation: { pathname: string }; nextLocation: { pathname: string } }
/** For the router: whether a link, the Back button or any other move inside the app has to wait for an answer. */
export const blocksPage = ({ currentLocation, nextLocation }: Move) =>
  unsaved.mustAsk({ by: 'opening a page', from: currentLocation.pathname, to: nextLocation.pathname });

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
