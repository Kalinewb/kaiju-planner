// Saves the open project on this device while "Read your plans without a connection" is on and this device keeps plans.
import { api } from './api.ts';
import { pruneCopies, readCopies, saveCopy } from './plan-copies.ts';
import { planDocument } from './plan-document.ts';
import { KEEPING, stored } from './plan-keys.ts';

const EVERY = 10 * 60_000;
/** A timer and the clock may differ by a moment, and that must not skip a turn. */
const SLACK = 1000;

/** Saves now and every 10 minutes. A run that fails leaves the copies as they are. Returns a stop function. */
export function keepPlans(pid: string | undefined): () => void {
  let stopped = false;
  // Asked again before every write: another tab may have pressed "Stop keeping them" while the planner was answering.
  const mayWrite = () => !stopped && stored(KEEPING);
  const run = async () => {
    if (!mayWrite() || document.hidden) return;
    const started = Date.now();
    if (!readCopies().copies.length && !pid) return;
    try {
      const projects = await api.list({ kind: 'project' });
      if (!mayWrite()) return;
      pruneCopies(projects.map((p) => p.id));
      const project = projects.find((p) => p.id === pid);
      if (!project) return;
      const had = readCopies().copies.find((c) => c.project_id === project.id);
      if (had && Math.abs(started - Date.parse(had.saved_at)) < EVERY - SLACK) return;
      const [features, tasks, issues, phases] = await Promise.all(['feature', 'task', 'issue', 'phase'].map((kind) => api.list({ project: project.id, kind })));
      if (!mayWrite()) return;
      // The time the reading began: a change made since may be missing from the copy.
      const now = new Date(started);
      saveCopy({ project_id: project.id, title: project.title, saved_at: now.toISOString(), plan: planDocument({ project, features, tasks, issues, phases, now }) });
    } catch { /* no answer: the earlier copy stays, and the next run tries again */ }
  };
  void run();
  const timer = setInterval(() => void run(), EVERY);
  return () => { stopped = true; clearInterval(timer); };
}
