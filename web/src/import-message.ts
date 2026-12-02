import { ApiError, BAD_ANSWER } from './api.ts';

const FAILED = 'Could not import the file.';
const PICK_EXPORT = "Choose a file made with 'Export everything', then try again.";

/** What Settings says when an import fails: what happened and what to do next, never a raw exception. */
export function importFailed(error: unknown): string {
  // Reading the text as JSON failed, so it never reached the planner.
  if (error instanceof SyntaxError) return `${FAILED} It is not a Kaiju export. ${PICK_EXPORT}`;
  // Anything else that did not come from the planner happened while the browser was opening the file.
  if (!(error instanceof ApiError)) return `${FAILED} It could not be opened. Check that it is still there, then choose it again.`;
  // Too large, with no words from the planner: a smaller limit in between (a proxy) refused it. A real export can be
  // that large, so choosing the file again would not help; the limit has to be raised.
  if (error.status === 413 && error.message === BAD_ANSWER) return `${FAILED} It is larger than your planner's setup accepts. Ask whoever set up your planner to allow larger uploads, then try again.`;
  const said = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
  // The planner's own size limit, and a damaged export ("…and import the new file."), already say what to do.
  if (error.status === 413 || /try again|import the new file/i.test(said)) return `${FAILED} ${said}`;
  return `${FAILED} ${said} ${error.status === 400 ? PICK_EXPORT : 'Reload the page, then try again.'}`;
}

/** What Settings says when an import worked. Older planners do not say how many pictures came along. */
export function importDone(r: { imported: number; pictures?: number; projects: string[] }): string {
  const pictures = r.pictures ? ` and ${r.pictures} ${r.pictures === 1 ? 'picture' : 'pictures'}` : '';
  return `Imported ${r.imported} records${pictures} as ${r.projects.length === 1 ? '1 new project' : `${r.projects.length} new projects`}. Safety copy kept on the server.`;
}
