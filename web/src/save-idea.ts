// Saving an idea: one place for the idea box (idea-box.tsx) and the New idea page (idea-page.tsx).
// It saves as a new feature with the status Idea. When the planner cannot be reached the words, with their details,
// are kept on this device (held-notes.ts). It says what happened; each screen puts that in its own words.
import type { Entity } from '../../shared/schema.ts';
import { connection } from './connection.ts';
import { addNote } from './held-notes.ts';
import { createQuick } from './quickadd.tsx';
import { rememberProject } from './idea-box.ts';

export type IdeaResult =
  | { how: 'saved'; entity: Entity }
  /** No connection: kept on this device, to be added from the bar at the top. */
  | { how: 'kept' }
  /** `keepFailed`: there was no connection and this device could not keep the words either; `message` says why. */
  | { how: 'failed'; message: string; keepFailed: boolean };

/** What the screens say after a kept idea. */
export const keptSaid = (projectTitle: string) =>
  `There is no connection to your planner. Your idea is kept on this device and is waiting to be added to ${projectTitle}. It is added when you press Add on the bar at the top, once you are connected again.`;
export const keepFailedSaid = (reason: string) => `Not saved: there is no connection to your planner. ${reason}`;

/** Saves `name` (and `details`, if any) as an idea in `project`, and remembers the project for the next one. Never throws. */
export async function saveIdea(project: { id: string; title: string }, name: string, details = ''): Promise<IdeaResult> {
  // Details of only spaces or line breaks are no details, here as in createQuick and the kept notes.
  if (!details.trim()) details = '';
  try {
    const entity = await createQuick(project.id, 'feature', name, '', details || undefined);
    rememberProject(project.id);
    return { how: 'saved', entity };
  } catch (x) {
    const status = (x as { status?: unknown } | null)?.status;
    if (status === 0 || connection.lost()) {
      const kept = addNote({ text: name, ...(details ? { details } : {}), kind: 'feature', project_id: project.id, project_title: project.title, tried: new Date().toISOString() });
      return kept.ok ? { how: 'kept' } : { how: 'failed', message: kept.message, keepFailed: true };
    }
    return { how: 'failed', message: (x as Error).message, keepFailed: false };
  }
}
