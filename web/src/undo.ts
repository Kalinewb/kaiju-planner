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
  offerUndo(`Deleted "${title || 'Untitled'}"`, r.trash_id, `Restored "${title || 'Untitled'}".`);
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

/** Call after a status change worked. `item` is the record as it was just before. */
export function offerStatusUndo(item: { id: string; kind: string; title: string; status: string }, to: string) {
  offerStep(`status:${item.id}`, `"${item.title || 'Untitled'}" is now ${to}.`, statusUndo(api, item, item.status, to));
}

/** Call after a component was moved inside another one ('' is the top level). */
export function offerPlaceUndo(item: { id: string; title: string }, from: string, to: string) {
  offerStep(`place:${item.id}`, `Moved "${item.title || 'Untitled'}".`, placeUndo(api, item, from, to));
}

/** Call after a phase was moved up or down. `before` and `after` are the whole project's phases, in order. */
export function offerPhaseOrderUndo(project: string, title: string, before: string[], after: string[]) {
  const list = async () => (await api.list({ project, kind: 'phase' })).map((p) => p.id);
  offerStep(`phases:${project}`, `Moved the phase "${title || 'Untitled'}".`, orderUndo({ list, reorder: api.reorder }, title, before, after));
}
