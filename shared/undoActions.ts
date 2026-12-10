// What Undo does after a move or a status change. It asks the planner the same way the change itself did, so the
// planner's rules apply to it too, and it never writes over a change made since.
import { KINDS } from './schema.ts';
import type { Entity } from './schema.ts';

/** `run` resolves once things are as they were, and `done` then says so. It rejects with plain words and changes nothing. */
export interface UndoStep { run: () => Promise<void>; done: string }

type Get = (id: string) => Promise<{ entity: Entity }>;

const GONE = 'It is not here any more. If it was deleted, restore it from the Trash.';
const name = (title: string) => `"${title || 'Untitled'}"`;

async function now(get: Get, id: string): Promise<Entity> {
  try { return (await get(id)).entity; }
  catch (x) { throw (x as { status?: number }).status === 404 ? new Error(GONE) : x; }
}

/** Null when there is no earlier status to go back to. */
export function statusUndo(api: { get: Get; setStatus: (id: string, status: string, confirmed: boolean) => Promise<unknown> },
  item: { id: string; kind: string; title: string }, from: string, to: string): UndoStep | null {
  if (from === to || !KINDS[item.kind]?.statuses?.includes(from)) return null;
  return {
    done: `${name(item.title)} is back to ${from}.`,
    run: async () => {
      const { status } = await now(api.get, item.id);
      if (status === from) return;
      if (status !== to) throw new Error(`The status of ${name(item.title)} was changed again since, so it was left as ${status}.`);
      // Pressing Undo is the confirmation the planner asks for before anything becomes Completed again.
      await api.setStatus(item.id, from, from === 'Completed');
    },
  };
}

/** For a component moved inside another one. `from` and `to` are the ids it was inside, '' for the top level. */
export function placeUndo(api: { get: Get; update: (id: string, b: { data: Record<string, string>; if_updated_at: string }) => Promise<unknown> },
  item: { id: string; title: string }, from: string, to: string): UndoStep | null {
  if (from === to) return null;
  return {
    done: `Moved ${name(item.title)} back.`,
    run: async () => {
      const e = await now(api.get, item.id);
      const at = e.data.parent_id || '';
      if (at === from) return;
      if (at !== to) throw new Error(`${name(item.title)} was moved again since, so it was left where it is.`);
      await api.update(item.id, { data: { parent_id: from }, if_updated_at: e.updated_at });
    },
  };
}

/** For a changed order. `list` reads the ids as they are ordered now; `before` and `after` are the order around the move. */
export function orderUndo(api: { list: () => Promise<string[]>; reorder: (ids: string[]) => Promise<unknown> },
  title: string, before: string[], after: string[]): UndoStep | null {
  if (before.join() === after.join()) return null;
  return {
    done: `Moved ${name(title)} back.`,
    run: async () => {
      const ids = await api.list();
      // Only the items the move knew about are compared, so one added since does not stand in the way.
      const here = new Set(ids);
      const order = ids.filter((id) => after.includes(id)).join();
      if (order === before.filter((id) => here.has(id)).join()) return;
      if (order !== after.filter((id) => here.has(id)).join()) throw new Error('The order was changed again since, so it was left as it is.');
      // The planner refuses the whole order if one of these has been deleted.
      await api.reorder(before);
    },
  };
}
