// Saving an export file, and saying when it is too large to import again. No React here, so it is tested without a browser.
import { IMPORT_MAX_BYTES, megabytes, overImportLimit } from '../../shared/importLimit.ts';
import { ApiError } from './api.ts';

export interface ExportResult { tone: 'ok' | 'missing-pictures' | 'too-large' | 'failed'; message: string }

export interface ExportSteps {
  fetchFile: (projectId?: string) => Promise<Blob & { missingPictures?: number }>;
  save: (file: Blob, name: string) => void; // puts the file in the browser's downloads
}

/**
 * A title as part of a file name: its words, in any language, joined by single dashes, at most 60 characters.
 * A mark stays only with the letter or number it belongs to, so what is left of an emoji never reaches the name.
 */
function fileNamePart(title: string, fallback: string): string {
  let part = '';
  for (const [word] of title.normalize('NFC').matchAll(/(?:[\p{L}\p{N}]\p{M}*)+/gu)) {
    for (const [letter] of ((part ? ' ' : '') + word).matchAll(/ ?[^ ]\p{M}*/gu)) {
      if ([...part, ...letter].length > 60) return part || fallback;
      part += letter.replace(' ', '-');
    }
  }
  return part || fallback;
}

/** The name of a downloaded brief or design, for example "brief-sign-in.md". */
export function markdownFileName(kind: 'brief' | 'ui-design', title: string): string {
  return `${kind}-${fileNamePart(title.toLowerCase(), 'untitled')}.md`;
}

/** The name of the downloaded file. A project's file carries the project's name, so the files can be told apart. */
export function exportFileName(project: string | undefined, day: Date = new Date()): string {
  const name = project === undefined ? 'export' : fileNamePart(project, 'project');
  return `kaiju-planner-${name}-${day.toISOString().slice(0, 10)}.json`;
}

/**
 * Saves the export of one project, or of everything when none is given, and says how it went. A file over the import
 * limit is still saved, since it holds the data, but the person is told not to count on it and what to do instead.
 */
export async function saveExport({ fetchFile, save }: ExportSteps, project?: { id: string; title: string }, limit: number = IMPORT_MAX_BYTES): Promise<ExportResult> {
  const name = exportFileName(project?.title);
  let size: number;
  let missing: number;
  try {
    const file = await fetchFile(project?.id);
    size = file.size;
    missing = file.missingPictures ?? 0;
    save(file, name);
  } catch (error) { return { tone: 'failed', message: exportFailed(error) }; }
  if (!overImportLimit(size, limit)) {
    return missing > 0
      ? { tone: 'missing-pictures', message: `Your export is saved as “${name}”, but it is not complete. ${missingPictures(missing)}` }
      : { tone: 'ok', message: `Your export is ready. Look for “${name}” in your downloads.` };
  }
  const sizes = `is ${megabytes(size)}, and your planner can only import files up to ${megabytes(limit)}`;
  const tooLarge = project
    ? `Do not count on this file as a backup: “${name}” ${sizes}. Ask whoever set up your planner to back up the whole planner, so “${project.title}” stays safe.`
    : `Do not count on this file as a backup: “${name}” ${sizes}. Use “Export one project” below to save each project on its own, and keep every file.`;
  return { tone: 'too-large', message: missing > 0 ? `${missingPictures(missing)} ${tooLarge}` : tooLarge };
}

/** What a person needs to know when pictures could not go into the file, and what to do about it. */
function missingPictures(count: number): string {
  const which = count === 1 ? '1 picture is' : `${count} pictures are`;
  return `${which} missing from your planner, so the file leaves ${count === 1 ? 'it' : 'them'} out and ${count === 1 ? 'its screenshot' : 'their screenshots'} will show no picture when imported. Open the screenshots that show no picture and upload ${count === 1 ? 'it' : 'them'} again, or ask whoever set up your planner to restore the “files” folder from a backup. Then export again.`;
}

function exportFailed(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Could not export. Your browser could not save the file. Reload the page, then try again.';
  const said = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
  return `Could not export. ${said}${/try again/i.test(said) ? '' : ' Press the button to try again.'}`;
}

/** Hands a file to the browser's downloads. */
export function downloadFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body?.appendChild(link); // the screen tests' stand-in page has no body and no remove()
  link.click();
  link.remove?.();
  // Not at once: some browsers ask first, and read the file only after the answer.
  const timer: unknown = setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
  (timer as { unref?: () => void }).unref?.(); // a number in browsers; in the tests, do not wait for it
}
