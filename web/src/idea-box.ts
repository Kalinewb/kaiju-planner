// The idea box on the Overview (Settings → Experimental → Idea box): which project an idea goes to, and what this device remembers.
// Pure where it can be: storage can be passed in.

const LAST = 'kaiju-idea-box-project';

/** The project used last on this device, if it can be read. */
export function lastProject(storage?: Pick<Storage, 'getItem'>): string | undefined {
  try { return (storage ?? localStorage).getItem(LAST) || undefined; } catch { return undefined; }
}

/** Remembers the project, so the next idea goes there with no question. Storage that is blocked is no loss: the box asks again. */
export function rememberProject(id: string, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? localStorage).setItem(LAST, id); } catch { /* the choice is asked for again next time */ }
}

/**
 * Where an idea goes: the project just chosen here, else the one open on the Overview (its Chat tab), else the one used
 * last on this device, else the only project there is. Nothing (undefined) means the person is asked once.
 * Only a project that still exists counts.
 */
export function pickProject(projects: readonly { id: string }[], ...tries: (string | undefined)[]): string | undefined {
  for (const id of tries) if (id && projects.some((p) => p.id === id)) return id;
  return projects.length === 1 ? projects[0].id : undefined;
}

let open: string | undefined;
const watchers = new Set<() => void>();

/** The Overview's chat says which project's tab is open (undefined when it closes). */
export function setOpenProject(id: string | undefined): void {
  if (open === id) return;
  open = id; watchers.forEach((f) => f());
}
export const openProject = () => open;
export function watchOpenProject(f: () => void): () => void { watchers.add(f); return () => { watchers.delete(f); }; }
