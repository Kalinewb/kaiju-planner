// "Answers to your ideas" (experimental): what the AI team said about an idea the owner wrote. Nothing is stored for it:
// the answer is read from the status, the reason comments, the status changes in History and the questions about the idea.
import { FEATURE_STATUSES } from './schema.ts';
import { questionWaiting } from './chatView.ts';
import type { ChatRecord } from './chatView.ts';
import { readStatusSentence } from './statusSentence.ts';

export type IdeaState = 'question' | 'waiting' | 'aside' | 'taken';
export interface IdeaReply {
  state: IdeaState;
  /** 'taken' and 'aside': why, in the team's words. 'question': what they ask. 'waiting': empty. */
  reason: string;
  /** When the answer or the question came; for 'waiting', since when the idea waits. */
  at: string;
  decision_id?: string;
}

/** A comment as these rules read it. Lists of them are oldest first. */
export interface Said { author: string; body: string; at: string }
export interface IdeaFacts {
  idea: { status: string; approved: unknown; created_at: string };
  /** The owner wrote the idea: Store.authorship(...).record. */
  ownerWrote: boolean;
  comments: Said[];
  /** The idea's status changes in History, oldest first. `toIdea`: it was put back to Idea. */
  changes: { by: string; at: string; toIdea: boolean }[];
  /** The decisions whose feature_id is this idea. */
  questions: (ChatRecord & { id: string; title: string; created_at: string; comments: Said[] })[];
}

const OWNER = 'You';
const TEAM = 'Claude Code';
/** The statuses of an idea that was taken on and is not finished. */
const TAKEN_ON = ['Proposed', 'Needs clarification', 'Under review', 'Approved', 'Planned', 'In development', 'Testing'];

/** The team's answers among the comments on an idea, oldest first. `index` is the comment's place in the list. */
export function teamAnswers(comments: Said[]): { from: string; to: string; reason: string; at: string; index: number }[] {
  return comments.flatMap((c, index) => {
    const said = c.author === TEAM ? readStatusSentence(c.body) : null;
    return said && FEATURE_STATUSES.includes(said.from) && FEATURE_STATUSES.includes(said.to) ? [{ ...said, at: c.at, index }] : [];
  });
}

/** Where an idea stands with the AI team, or null when there is nothing to say about it. */
export function ideaReply({ idea, ownerWrote, comments, changes, questions }: IdeaFacts): IdeaReply | null {
  if (!ownerWrote) return null;
  const putBack = changes.findLast((c) => c.by === OWNER && c.toIdea)?.at ?? '';

  if (idea.status === 'Idea') {
    // A written reply leaves the question open, but then it is the team's turn.
    const open = questions.find((q) => questionWaiting(q) && q.comments.at(-1)?.author !== OWNER);
    if (open) return { state: 'question', reason: (open.data.question ?? '').trim() || open.title, at: open.comments.at(-1)?.at ?? open.created_at, decision_id: open.id };
    return idea.approved ? null : { state: 'waiting', reason: '', at: putBack || idea.created_at };
  }

  // Once the owner put the idea back, what was said before no longer counts.
  const answers = teamAnswers(comments).filter((a) => a.at >= putBack);
  if (idea.status === 'On hold' || idea.status === 'Rejected') {
    const answer = answers.findLast((a) => a.to === idea.status);
    // A pause the owner made is never shown as the team's.
    return answer && !idea.approved && changes.at(-1)?.by !== OWNER ? { state: 'aside', reason: answer.reason, at: answer.at } : null;
  }
  const answer = TAKEN_ON.includes(idea.status) ? answers.findLast((a) => a.from === 'Idea' && a.to === 'Proposed') : undefined;
  return answer ? { state: 'taken', reason: answer.reason, at: answer.at } : null;
}
