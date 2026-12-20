import { api, ApiError } from './api.ts';
import { dismiss, toast } from './toast.tsx';
import { orderUndo, placeUndo, statusUndo } from '../../shared/undoActions.ts';
import type { UndoStep } from '../../shared/undoActions.ts';

/** Says what was just moved to the trash and offers Undo for ten seconds. */
export function offerUndo(text: string, trashId: string, restored: string) {
  toast(text, { action: { label: 'Undo', run: async () => { try { await api.restore(trashId); toast(restored); } catch (x) { toast((x as Error).message, { tone: 'bad' }); } } } });
}

/** Deletes something (it goes to the trash first) and offers Undo for ten seconds. */
export async function removeWithUndo(id: string, title: string, force = false) {
  const r = await api.remove(id, force);
  offerUndo(`Deleted “${title || 'Untitled'}”`, r.trash_id, `Restored “${title || 'Untitled'}”.`);
  return r;
}

/** The Undo message on screen for each thing that can be moved or restatused: a newer change replaces the older one. */
const offered = new Map<string, number>();

async function runStep(step: UndoStep) {
  try { await step.run(); toast(step.done); }
  catch (x) {
    // A lost connection or a server fault may pass, so those can be tried again. A refusal would only be refused again.
    const retry = x instanceof ApiError && (x.status === 0 || x.status >= 500);
    toast(`Could not undo. ${(x as Error).message}`, { tone: 'bad', action: retry ? { label: 'Try again', run: () => runStep(step) } : undefined });
  }
}

function offerStep(key: string, text: string, step: UndoStep | null) {
  const older = offered.get(key);
  if (older !== undefined) dismiss(older);
  if (step) offered.set(key, toast(text, { action: { label: 'Undo', run: () => runStep(step) } }));
}

/**
 * The question asked before anything is marked Completed, in its one set of words: by the status picker (status.tsx) and
 * by the Try it cards (try-it.tsx). It lives beside the Undo message that follows a status change, which both use too.
 */
export const completedQuestion = (title: string) => ({
  title: 'Mark as completed?',
  confirmLabel: 'Yes, it is completed',
  body: `Nothing is marked completed automatically. Please confirm that “${title || 'this'}” is really finished.`,
});

/** Call after a status change worked. `item` is the record as it was just before. */
export function offerStatusUndo(item: { id: string; kind: string; title: string; status: string }, to: string) {
  offerStep(`status:${item.id}`, `“${item.title || 'Untitled'}” is now ${to}.`, statusUndo(api, item, item.status, to));
}

/** Call after a component was moved inside another one ('' is the top level). */
export function offerPlaceUndo(item: { id: string; title: string }, from: string, to: string) {
  offerStep(`place:${item.id}`, `Moved “${item.title || 'Untitled'}”.`, placeUndo(api, item, from, to));
}

/** Call after a phase or a feature was moved up or down. `before` and `after` are all the project's records of that kind, in order. */
export function offerOrderUndo(project: string, kind: 'phase' | 'feature', title: string, before: string[], after: string[]) {
  const list = async () => (await api.list({ project, kind })).map((x) => x.id);
  const name = title || 'Untitled';
  const text = kind === 'phase' ? `Moved the phase “${name}”.` : `Moved “${name}”.`;
  offerStep(`${kind}s:${project}`, text, orderUndo({ list, reorder: api.reorder }, title, before, after));
}
