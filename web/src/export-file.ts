// Saving an export file, and saying when it is too large to import again. No React here, so it is tested without a browser.
import { IMPORT_MAX_BYTES, megabytes, overImportLimit } from '../../shared/importLimit.ts';
import { ApiError } from './api.ts';

export interface ExportResult { tone: 'ok' | 'too-large' | 'failed'; message: string }

export interface ExportSteps {
  fetchFile: (projectId?: string) => Promise<Blob>;
  save: (file: Blob, name: string) => void; // puts the file in the browser's downloads
}

/** The name of the downloaded file. A project's file carries the project's name, so the files can be told apart. */
export function exportFileName(project: string | undefined, day: Date = new Date()): string {
  const name = project === undefined ? 'export' : project.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'project';
  return `kaiju-planner-${name}-${day.toISOString().slice(0, 10)}.json`;
}

/**
 * Saves the export of one project, or of everything when none is given, and says how it went. A file over the import
 * limit is still saved, since it holds the data, but the person is told not to count on it and what to do instead.
 */
export async function saveExport({ fetchFile, save }: ExportSteps, project?: { id: string; title: string }, limit: number = IMPORT_MAX_BYTES): Promise<ExportResult> {
  const name = exportFileName(project?.title);
  let size: number;
  try {
    const file = await fetchFile(project?.id);
    size = file.size;
    save(file, name);
  } catch (error) { return { tone: 'failed', message: exportFailed(error) }; }
  if (!overImportLimit(size, limit)) return { tone: 'ok', message: `Your export is ready. Look for “${name}” in your downloads.` };
  const sizes = `is ${megabytes(size)}, and your planner can only import files up to ${megabytes(limit)}`;
  return {
    tone: 'too-large',
    message: project
      ? `Do not count on this file as a backup: “${name}” ${sizes}. Ask whoever set up your planner to back up the whole planner, so “${project.title}” stays safe.`
      : `Do not count on this file as a backup: “${name}” ${sizes}. Use “Export one project” below to save each project on its own, and keep every file.`,
  };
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
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Not at once: some browsers ask first, and read the file only after the answer.
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}
