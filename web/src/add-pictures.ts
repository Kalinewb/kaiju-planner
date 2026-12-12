import { counted } from './plural.ts';

export interface AddResult { added: number; failed: { name: string; reason: string }[] }

/** What to say after adding pictures: the old one-line message when all went in, otherwise how many were added, which ones were not, and what to do next. */
export function addMessage(r: AddResult): { text: string; tone: 'ok' | 'bad' } {
  if (!r.failed.length) return { text: `Added ${counted(r.added, 'picture')}.`, tone: 'ok' };
  const names = r.failed.map((f) => f.name || 'a picture without a name').join(', ');
  const reasons = [...new Set(r.failed.map((f) => f.reason).filter(Boolean))];
  const why = reasons.length === 1 ? ` ${reasons[0]}` : '';
  const total = r.added + r.failed.length;
  const head = r.added ? `Added ${r.added} of ${counted(total, 'picture')}.` : total === 1 ? 'The picture was not added.' : 'No pictures were added.';
  const next = r.failed.length === 1 ? 'Add it again.' : 'Add them again.';
  return { text: `${head} ${r.failed.length === 1 ? 'This one did not upload' : 'These did not upload'}: ${names}.${why} ${next}`, tone: 'bad' };
}

/** Adds the pictures one at a time. One that fails does not stop the others; it is listed in `failed` with the reason in the words the planner gave. */
export async function addEach(files: File[], add: (f: File) => Promise<void>): Promise<AddResult> {
  const r: AddResult = { added: 0, failed: [] };
  for (const f of files) {
    try { await add(f); r.added++; } catch (x) { r.failed.push({ name: f.name, reason: (x as Error)?.message ?? '' }); }
  }
  return r;
}
