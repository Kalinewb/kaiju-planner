// Ready-made requests the owner can send Claude Code from a waiting question. Pure, so the page and the tests share them.
// The texts appear in the owner's own Chat bubble: plain words, no tool names.
import type { ChatCard } from './chatView.ts';

export interface QuickAsk { label: string; text: string }

/**
 * The order in `suggest` matters. A connection that may only write drafts cannot comment, so it stops at the first step
 * and the question keeps waiting for the owner. Any stronger connection leaves a visible reply before changing anything.
 */
export const QUICK_ASKS = {
  suggest: {
    label: 'Suggest an answer',
    text: 'Please suggest an answer. First add a comment on this question that names the option you recommend and says why, in one sentence. If the comment is refused, change nothing. If it worked, also set the status to Proposed and fill in the chosen solution with that option, where you are allowed to.',
  },
  explain: {
    label: 'Explain it more simply',
    text: 'Please explain this question in simpler words, and what each option would mean for me.',
  },
} as const satisfies Record<string, QuickAsk>;

/** What can be asked about a question, in the order shown. Nothing for an answered one, or when there is no card. */
export function quickAsksFor(card: { state: ChatCard['state'] | 'answered' } | null): QuickAsk[] {
  if (card?.state === 'waiting') return [QUICK_ASKS.suggest, QUICK_ASKS.explain];
  if (card?.state === 'suggested') return [QUICK_ASKS.explain];
  return [];
}
