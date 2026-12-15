// "Answers to your ideas" (experimental): the ideas the owner wrote, each with what the AI team said about it.
// A read-only view (the rule is shared/ideaReply.ts). Nothing is stored for it.
import { HttpError } from './store.ts';
import type { Store } from './store.ts';
import type { Entity } from '../shared/schema.ts';
import { questionWaiting } from '../shared/chatView.ts';
import { ideaReply, teamAnswers } from '../shared/ideaReply.ts';
import type { IdeaState, Said } from '../shared/ideaReply.ts';
import { historyLineEndsIn } from '../shared/statusSentence.ts';
import { chosePrefix, requireProject } from './chat.ts';
import { ideaRepliesOn } from './experimental.ts';

export const IDEAS_OFF = 'Answers to your ideas is turned off. Turn it on in Settings, Experimental.';

/** Something the owner said that the team has not handled yet: about the idea itself, or about a question on it. */
export interface OwnerSaid { at: string; text: string; decision_id?: string; question?: string }
export interface IdeaRow {
  id: string; project_id: string; project: string; title: string; description: string;
  state: IdeaState; reason: string; at: string; decision_id: string | null; owner_said: OwnerSaid[];
}

/** A line of History these answers need: a status change of a feature, or the owner answering a decision. */
interface Line { entity_id: string; kind: string; action: string; summary: string; actor: string; at: string }

/** When the owner gave the answer a decision holds now, or '' when it is still open, set aside or not the owner's. */
function ownerChoseAt(d: Entity, lines: Line[]): string {
  if (questionWaiting(d) || !(d.data.chosen ?? '').trim() || d.status === 'Rejected' || d.status === 'Superseded') return '';
  const last = (action: string) => lines.findLast((l) => l.action === action)?.at ?? '';
  // Their own text counts from when they wrote it; a suggestion from Claude becomes theirs when they approve it.
  return (d.prov.chosen !== 'ai' && last('edited')) || last('approved');
}

/** The chosen answers and the owner's comments, on the idea and its questions, since the team's last answer. */
function ownerSaid(comments: Said[], questions: (Entity & { comments: Said[] })[], lines: Map<string, Line[]>): OwnerSaid[] {
  const last = teamAnswers(comments).at(-1);
  const since = last?.at ?? '';
  const mine = (c: Said) => c.author === 'You';
  const said: OwnerSaid[] = comments.slice(last ? last.index + 1 : 0).filter(mine).map((c) => ({ at: c.at, text: c.body }));
  for (const q of questions) {
    const about = { decision_id: q.id, question: (q.data.question ?? '').trim() || q.title };
    const words = q.comments.filter((c) => mine(c) && c.at >= since);
    const at = ownerChoseAt(q, lines.get(q.id) ?? []);
    // Chat saves the choice as a comment too. Answered on the decision's own page there is none, so it is said here.
    const chose = chosePrefix + (q.data.chosen ?? '').trim();
    if (at && at >= since && !words.some((c) => c.body === chose || c.body.startsWith(`${chose}\n`))) said.push({ at, text: chose, ...about });
    said.push(...words.map((c) => ({ at: c.at, text: c.body, ...about })));
  }
  return said.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const groupBy = <T>(rows: T[], key: (row: T) => string) => {
  const out = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); const l = out.get(k); if (l) l.push(r); else out.set(k, [r]); }
  return out;
};

/** The ideas of one project. Comments, History and decisions are each read once for the whole project, never per idea. */
function projectIdeas(store: Store, project: Entity): (IdeaRow & { created_at: string })[] {
  const wrote = store.authorship(project.id);
  const ideas = store.list({ project_id: project.id, kind: 'feature' }).filter((f) => wrote(f).record);
  if (!ideas.length) return [];
  const comments = store.commentsFor(project.id);
  const decisions = store.list({ project_id: project.id, kind: 'decision' }).filter((d) => d.data.feature_id).map((d) => ({ ...d, comments: comments[d.id] ?? [] }));
  const questions = groupBy(decisions, (d) => d.data.feature_id);
  const lines = groupBy(store.db.prepare(`SELECT entity_id, kind, action, summary, actor, at FROM history WHERE project_id = ? AND entity_id IS NOT NULL AND (
      (kind = 'feature' AND action = 'status')
      OR (kind = 'decision' AND actor = 'You' AND (action = 'approved'
        OR (action = 'edited' AND COALESCE(json_extract(before, '$.chosen'), '') <> COALESCE(json_extract(after, '$.chosen'), '')))))
    ORDER BY at, rowid`).all(project.id) as unknown as Line[], (l) => l.entity_id);
  return ideas.flatMap((f) => {
    const on = { comments: comments[f.id] ?? [], questions: questions.get(f.id) ?? [] };
    const changes = (lines.get(f.id) ?? []).map((l) => ({ by: l.actor, at: l.at, toIdea: historyLineEndsIn(l.summary, 'Idea') }));
    const reply = ideaReply({ idea: f, ownerWrote: true, changes, ...on });
    return reply ? [{
      id: f.id, project_id: project.id, project: project.title, title: f.title, description: f.data.description ?? '',
      state: reply.state, reason: reply.reason, at: reply.at, decision_id: reply.decision_id ?? null,
      owner_said: ownerSaid(on.comments, on.questions, lines), created_at: f.created_at,
    }] : [];
  });
}

/** GET /api/ideas: every idea of the owner's that has a state, oldest first, in one project or in all of them. */
export function ideasList(store: Store, pid?: string): { ideas: IdeaRow[] } {
  if (!ideaRepliesOn(store.db)) throw new HttpError(404, IDEAS_OFF, { code: 'off' });
  const projects = pid === undefined ? store.list({ kind: 'project' }) : [requireProject(store, pid)];
  const rows = projects.flatMap((p) => projectIdeas(store, p)).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  return { ideas: rows.map(({ created_at: _, ...row }) => row) };
}
