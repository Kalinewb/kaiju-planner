import { ApiError, BAD_ANSWER } from './api.ts';
import { IMPORT_MAX_MB, megabytes, overImportLimit } from '../../shared/importLimit.ts';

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

type Imported = { imported: number; pictures?: number; without_picture?: number; projects: string[]; warnings?: string[] };

/** What the planner left out of the file and why, one sentence each, after the main message. Older planners send none. */
const leftOutWords = (r: Imported): string => (r.warnings?.length ? ` ${r.warnings.join(' ')}` : '');

/** What to do about screenshots whose picture did not come along, or nothing when all of them have one. */
function pictureAgain(n: number): string {
  if (!n) return '';
  const [what, it, entry] = n === 1 ? ['1 screenshot arrived without its picture', 'it', 'the old entry that shows no picture']
    : [`${n} screenshots arrived without their pictures`, 'them', 'the old entries that show no picture'];
  return ` ${what}, so upload ${it} again: open Screenshots in the new project, press Add pictures, then delete ${entry}.`;
}

/** What Settings says when an import worked. Older planners do not say how many pictures came along. */
export function importDone(r: Imported): string {
  const pictures = r.pictures ? ` and ${r.pictures} ${r.pictures === 1 ? 'picture' : 'pictures'}` : '';
  return `Imported ${r.imported} ${r.imported === 1 ? 'record' : 'records'}${pictures} as ${r.projects.length === 1 ? '1 new project' : `${r.projects.length} new projects`}. Safety copy kept on the server.${pictureAgain(r.without_picture ?? 0)}${leftOutWords(r)}`;
}

/** What Settings says when a project came back from a daily safety copy: the same report as an import, with its new name. */
export function broughtBack(name: string, r: Imported): string {
  const pictures = r.pictures ? ` and ${r.pictures} ${r.pictures === 1 ? 'picture' : 'pictures'}` : '';
  return `Added "${name}" as a new project, with ${r.imported} ${r.imported === 1 ? 'record' : 'records'}${pictures}. Safety copy kept on the server.${pictureAgain(r.without_picture ?? 0)}${leftOutWords(r)}`;
}

/** What Settings says when a project could not be brought back: the planner's reason, and what to do next. */
export function bringBackFailed(error: unknown): string {
  const said = error instanceof Error && error.message ? (/[.!?]$/.test(error.message) ? error.message : `${error.message}.`) : '';
  // The planner's own reasons already say what to do (reload, try again, turn it on, ask whoever set it up).
  return `Could not bring the project back. ${said && /try again|reload|turn on|ask whoever|another day/i.test(said) ? said : `${said} Reload the page, then try again.`.trim()}`;
}

/** What Settings says when the chosen file is over the import limit. Nothing was read or sent. */
export function importTooLarge(bytes: number): string {
  return `${FAILED} The file is ${megabytes(bytes)}, and the planner imports files up to ${IMPORT_MAX_MB} MB, so nothing was imported. On the planner the file came from, open 'Export one project' to save each project in its own file, then import those files one at a time.`;
}

/** Imports the file the user chose and says how it went. A file over the limit is refused before it is read. */
export async function importChosenFile(
  file: { size: number; text(): Promise<string> },
  send: (data: unknown) => Promise<Imported>,
): Promise<string> {
  if (overImportLimit(file.size)) return importTooLarge(file.size);
  try { return importDone(await send(JSON.parse(await file.text()))); } catch (x) { return importFailed(x); }
}
