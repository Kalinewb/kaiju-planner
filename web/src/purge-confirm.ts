// Deleting from the trash cannot be undone, so it always asks first. This holds the words and the
// steps; the Trash page only shows them.
import { KINDS } from '../../shared/schema.ts';
import { api, ApiError } from './api.ts';
import type { TrashRow } from './api.ts';

/** One item in the trash, or everything in it. */
export type ForGood = Pick<TrashRow, 'id' | 'kind' | 'title'> | 'everything';

export interface Question { title: string; body: string; confirmLabel: string }

const named = (item: { title: string }) => `"${item.title.trim() || 'Untitled'}"`;

/** A single removed comment or relationship. Its trash title already names it, quotes included. */
const ONE_ROW: Record<string, string> = { comment: 'Comment', link: 'Relationship', chat: 'Conversation' };

/** What kind of thing a trash entry is, in plain words. */
export const trashLabel = (kind: string) => KINDS[kind]?.label ?? ONE_ROW[kind] ?? 'Item';

export function question(what: ForGood): Question {
  if (what === 'everything') return { title: 'Empty the trash?', body: 'Everything in the trash will be deleted for good. It cannot be restored.', confirmLabel: 'Empty trash' };
  if (what.kind === 'chat') return { title: 'Delete for good?', body: 'This Planning assistant conversation will be deleted for good. It cannot be restored. Your project and the features you kept stay.', confirmLabel: 'Delete for good' };
  const kind = trashLabel(what.kind).toLowerCase();
  const inside = what.kind === 'project' ? ' and everything in it' : '';
  const name = ONE_ROW[what.kind] && what.title.trim() ? what.title.trim() : named(what);
  return { title: 'Delete for good?', body: `The ${kind} ${name}${inside} will be deleted for good. It cannot be restored.`, confirmLabel: 'Delete for good' };
}

export function failureMessage(what: ForGood, error: unknown): string {
  const happened = what === 'everything' ? 'Could not empty the trash.' : ONE_ROW[what.kind] ? `Could not delete this ${trashLabel(what.kind).toLowerCase()} for good.` : `Could not delete ${named(what)} for good.`;
  // Only an ApiError's message is written for people; anything else is left out.
  const why = error instanceof ApiError ? ` ${error.message}` : '';
  return happened + why + (/try again/i.test(why) ? '' : ' Wait a moment, then try again.');
}

export interface TrashScreen {
  /** Show this question, or close it (null). */
  ask: (q: Question | null) => void;
  /** Show this failure, or clear it (''). */
  fail: (message: string) => void;
  /** Read the trash again. */
  reload: () => void;
}

/** Nothing is deleted until confirm() is called for a question that is still open. */
export function deleteForGood(screen: TrashScreen) {
  let open: ForGood | null = null;
  const close = () => { open = null; screen.ask(null); };
  return {
    ask(what: ForGood) { open = what; screen.fail(''); screen.ask(question(what)); },
    cancel: close,
    async confirm() {
      const what = open;
      if (!what) return;
      close(); // first, so a second tap cannot delete twice
      try {
        await (what === 'everything' ? api.emptyTrash() : api.purge(what.id));
      } catch (x) {
        screen.fail(failureMessage(what, x));
      }
      screen.reload(); // after a failure too: a lost reply can hide a delete that did happen
    },
  };
}
