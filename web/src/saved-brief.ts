// What a saved brief remembers besides its text: whether it was complete, and which questions were open.
// Briefs saved before this was kept have neither, so they must never be shown as complete.
import type { Brief } from './api.ts';

/** A brief on screen. `complete` is null when a saved brief does not say. */
export type ShownBrief = Omit<Brief, 'complete'> & { complete: boolean | null };

/** The fields saved with a brief. One that does not know its state saves none, so it still does not know. */
export const briefState = (b: ShownBrief): Record<string, string> =>
  b.complete === null ? {} : { complete: b.complete ? 'yes' : 'no', questions: JSON.stringify(b.questions) };

function readQuestions(saved: string | undefined): string[] {
  try {
    const list: unknown = JSON.parse(saved ?? '');
    return Array.isArray(list) ? list.filter((q): q is string => typeof q === 'string') : [];
  } catch { return []; }
}

/** A saved brief as it was when it was saved. */
export function openSavedBrief(data: Record<string, string>): ShownBrief {
  const complete = data.complete === 'yes' ? true : data.complete === 'no' ? false : null;
  return { markdown: data.text ?? '', complete, questions: complete === false ? readQuestions(data.questions) : [] };
}

/** The sentence above the preview. */
export function briefSummary({ complete, questions }: ShownBrief): string {
  if (complete) return 'No open questions were found in the approved information.';
  if (complete === null) return 'This brief was saved without its list of open questions, so it may not be complete. Press "Regenerate" to see what is still unanswered now. Your saved brief is kept.';
  if (!questions.length) return 'Not complete: some questions need answers first. Press "Regenerate" to see them.';
  return `Not complete: ${questions.length === 1 ? '1 question needs' : `${questions.length} questions need`} answers first.`;
}
