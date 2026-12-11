// The import appends "Status according to the import (not applied, unverified): …" to an item's text.
// Once a real status has been set on the item, that note is history, not the current state.
// These rules decide that at display time only: the stored text is never changed.
import { KINDS } from './schema.ts';

export const IMPORT_NOTE_LEAD = 'Status according to the import (not applied, unverified): ';

/** A status nobody has chosen yet: the first one in the kind's list, or "Proposed" for a feature the import created. */
export function isStartingStatus(kind: string, status: string): boolean {
  const first = KINDS[kind]?.statuses?.[0];
  return !status || status === first || (kind === 'feature' && status === 'Proposed');
}

/**
 * Splits the text into what to show as usual and the import notes in it. A note is a paragraph (up to the next
 * blank line) that starts with the import's own wording. The notes come back without that wording.
 */
export function splitImportNote(text: string | undefined): { kept: string; notes: string[] } {
  const value = text ?? '';
  if (!value.includes(IMPORT_NOTE_LEAD)) return { kept: value, notes: [] };
  const kept: string[] = []; const notes: string[] = [];
  for (const para of value.split(/\n{2,}/)) {
    if (para.trimStart().startsWith(IMPORT_NOTE_LEAD)) notes.push(para.trimStart().slice(IMPORT_NOTE_LEAD.length).trim());
    else kept.push(para);
  }
  return { kept: kept.join('\n\n'), notes };
}

/**
 * What to show for a field. Before a status is set the text is shown as it is stored, so the note reads as the
 * current (unverified) state. After, the note moves to `notes`, to be shown as dated history or folded away.
 */
export function foldImportNote(kind: string, status: string, text: string | undefined): { kept: string; notes: string[] } {
  if (isStartingStatus(kind, status)) return { kept: text ?? '', notes: [] };
  return splitImportNote(text);
}
