import { api } from './api.ts';
import { toast } from './toast.tsx';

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
