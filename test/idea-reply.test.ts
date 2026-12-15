// "Answers to your ideas": the one rule that says where an idea stands with the AI team (shared/ideaReply.ts),
// and the sentence it reads, which is the one a status change really saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FEATURE_STATUSES } from '../shared/schema.ts';
import { buildBrief } from '../shared/brief.ts';
import { ideaReply, teamAnswers } from '../shared/ideaReply.ts';
import type { IdeaFacts, Said } from '../shared/ideaReply.ts';
import { historyLineEndsIn, readStatusSentence, statusHistoryLine, statusSentence } from '../shared/statusSentence.ts';

const T = (n: number) => `2026-12-01T10:00:${String(n).padStart(2, '0')}.000Z`;
const say = (n: number, author: string, body: string): Said => ({ at: T(n), author, body });
const answer = (n: number, from: string, to: string, reason: string) => say(n, 'Claude Code', statusSentence(from, to, reason));
const change = (n: number, by: string, toIdea = false) => ({ at: T(n), by, toIdea });
const ask = (over: Partial<IdeaFacts['questions'][number]> = {}) =>
  ({ id: 'q1', kind: 'decision', title: 'Colour', status: 'Not decided', data: { question: 'Which colour?' } as Record<string, string>, created_at: T(1), comments: [] as Said[], ...over });
/** An idea the owner wrote, with nothing said about it yet. */
const at = (status: string, over: Omit<Partial<IdeaFacts>, 'idea'> & { approved?: unknown } = {}) => {
  const { approved = null, ...rest } = over;
  return ideaReply({ idea: { status, approved, created_at: T(0) }, ownerWrote: true, comments: [], changes: [], questions: [], ...rest });
};

test('a new idea is waiting since it was written', () => {
  assert.deepEqual(at('Idea'), { state: 'waiting', reason: '', at: T(0) });
  assert.equal(at('Idea', { approved: { name: 'x' } }), null, 'an approved one waits for nothing');
});

test('an open question comes before waiting, and names the decision', () => {
  assert.deepEqual(at('Idea', { questions: [ask()] }), { state: 'question', reason: 'Which colour?', at: T(1), decision_id: 'q1' });
  assert.equal(at('Idea', { questions: [ask({ data: {} })] })?.reason, 'Colour', 'the title when the question has no text');
  assert.equal(at('Proposed', { questions: [ask()] }), null, 'only while the idea is an idea');
});

test('a question answered with a button or in writing makes the idea wait again; a later team comment asks again', () => {
  assert.equal(at('Idea', { questions: [ask({ status: 'Approved', data: { chosen: 'Red' }, comments: [say(2, 'You', 'Chose: Red')] })] })?.state, 'waiting');
  const written = [say(2, 'You', 'Neither, make it green')];
  assert.equal(at('Idea', { questions: [ask({ comments: written })] })?.state, 'waiting');
  const again = at('Idea', { questions: [ask({ comments: [...written, say(3, 'Claude Code', 'Light or dark green?')] })] });
  assert.deepEqual([again?.state, again?.at], ['question', T(3)]);
  assert.equal(at('Idea', { questions: [ask({ comments: written }), ask({ id: 'q2' })] })?.decision_id, 'q2', 'another question that is still open');
});

test('taken on: the reason of the newest Idea → Proposed, in every status up to Testing', () => {
  const comments = [answer(1, 'Idea', 'Proposed', 'Old words.'), answer(3, 'Idea', 'Proposed', 'It saves people a step.')];
  for (const status of FEATURE_STATUSES) {
    const taken = ['Proposed', 'Needs clarification', 'Under review', 'Approved', 'Planned', 'In development', 'Testing'].includes(status);
    const r = at(status, { comments });
    if (taken) assert.deepEqual(r, { state: 'taken', reason: 'It saves people a step.', at: T(3) }, status);
    else assert.notEqual(r?.state, 'taken', status);
  }
  assert.equal(at('Completed', { comments }), null);
  assert.equal(at('Approved', { comments, approved: {} })?.state, 'taken', 'approving it keeps the reason');
  assert.equal(at('Proposed'), null, 'moved without a reason');
  assert.equal(at('Proposed', { comments: [answer(1, 'On hold', 'Proposed', 'Back on.')] }), null, 'it was not an idea then');
});

test('set aside: from Idea or after it was taken on, and the later reason is the one shown', () => {
  const taken = answer(1, 'Idea', 'Proposed', 'Good one.');
  const aside = { state: 'aside', reason: 'It needs the new menu first.', at: T(2) };
  assert.deepEqual(at('On hold', { comments: [answer(2, 'Idea', 'On hold', aside.reason)], changes: [change(2, 'Claude Code')] }), aside);
  assert.deepEqual(at('On hold', { comments: [taken, answer(2, 'Proposed', 'On hold', aside.reason)], changes: [change(1, 'Claude Code'), change(2, 'Claude Code')] }), aside);
  assert.deepEqual(at('Rejected', { comments: [answer(2, 'Idea', 'Rejected', aside.reason)], changes: [change(2, 'Claude Code')] }), aside);
  assert.equal(at('Rejected', { comments: [answer(2, 'Idea', 'On hold', 'Later.')], changes: [change(2, 'Claude Code')] }), null, 'a reason for another status is not the reason');
});

test('a pause the owner made is never shown as the team\'s, also after an earlier team pause', () => {
  const comments = [answer(1, 'Idea', 'On hold', 'Later.'), answer(2, 'On hold', 'Proposed', 'Now.')];
  assert.equal(at('On hold', { comments, changes: [change(1, 'Claude Code'), change(2, 'Claude Code'), change(3, 'You')] }), null);
  assert.equal(at('On hold', { changes: [change(3, 'You')] }), null);
});

test('an approved idea on hold and an idea Claude wrote have no state', () => {
  const facts = { comments: [answer(1, 'Planned', 'On hold', 'Blocked.')], changes: [change(1, 'Claude Code')] };
  assert.equal(at('On hold', { ...facts, approved: {} }), null);
  for (const status of FEATURE_STATUSES) assert.equal(at(status, { ...facts, ownerWrote: false, questions: [ask()] }), null, status);
});

test('put back by the owner: waiting again, the old answer never returns, and a new one replaces it', () => {
  const old = [answer(1, 'Idea', 'Proposed', 'Old.'), answer(2, 'Proposed', 'On hold', 'Old pause.')];
  const changes = [change(1, 'Claude Code'), change(2, 'Claude Code'), change(3, 'You', true)];
  assert.deepEqual(at('Idea', { comments: old, changes }), { state: 'waiting', reason: '', at: T(3) });
  assert.equal(at('Proposed', { comments: old, changes: [...changes, change(4, 'You')] }), null, 'the owner moved it on themselves');
  assert.equal(at('On hold', { comments: old, changes: [...changes, change(4, 'Claude Code')] }), null, 'a pause without a reason does not borrow the old one');
  assert.equal(at('Proposed', { comments: [...old, answer(5, 'Idea', 'Proposed', 'New.')], changes: [...changes, change(5, 'Claude Code')] })?.reason, 'New.');
  assert.equal(at('Proposed', { comments: [...old, answer(3, 'Idea', 'Proposed', 'Same moment.')], changes })?.reason, 'Same moment.');
  assert.equal(at('Proposed', { comments: old, changes: [change(1, 'Claude Code'), change(3, 'Claude Code', true)] })?.reason, 'Old.', 'only the owner putting it back counts');
});

test('only a comment by exactly Claude Code that is the whole sentence is an answer', () => {
  const s = statusSentence('Idea', 'Proposed', 'Yes.');
  for (const c of [say(1, 'You', s), say(1, 'Claude', s), say(1, 'Claude Code (laptop)', s), say(1, 'Claude Code', `Note: ${s}`), say(1, 'Claude Code', `\n${s}`),
    say(1, 'Claude Code', 'Status Idea → Proposed. Reason: '), say(1, 'Claude Code', 'Status Idea → Proposed'), say(1, 'Claude Code', 'Status now → Proposed. Reason: x')])
    assert.equal(at('Proposed', { comments: [c] }), null, `${c.author}: ${c.body}`);
  assert.equal(teamAnswers([say(1, 'Claude Code', 'hello'), say(2, 'Claude Code', s)])[0].index, 1);
});

test('the sentence setStatus saves is the one the rule reads, word for word as before', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const title = 'Say "x": Proposed → Idea → On hold. Reason: none';
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: title } }).id;
  const reason = 'It is → Proposed. Reason: "two" lines.\nSecond (line)';
  const line = (actor: string) => (store.db.prepare("SELECT summary FROM history WHERE action = 'status' AND actor = ?").get(actor) as { summary: string }).summary;
  store.setStatus(id, 'On hold', false, 'Claude Code', reason);
  const [c] = store.comments(id);
  assert.equal(c.body, `Status Idea → On hold. Reason: ${reason}`);
  assert.deepEqual(readStatusSentence(c.body), { from: 'Idea', to: 'On hold', reason });
  assert.equal(at('On hold', { comments: [c] })?.reason, reason);
  assert.equal(line('Claude Code'), `Feature "${title}": Idea → On hold (reason: ${reason})`);
  assert.equal(historyLineEndsIn(line('Claude Code'), 'Idea'), false);
  store.setStatus(id, 'Idea');
  assert.equal(line('You'), `Feature "${title}": On hold → Idea`);
  assert.equal(historyLineEndsIn(line('You'), 'Idea'), true);
  assert.equal(historyLineEndsIn(statusHistoryLine('Feature', 'A', 'On hold', 'Idea', 'look "again": please'), 'Idea'), true);
  // Every status there is comes back as it went in.
  for (const from of FEATURE_STATUSES) for (const to of FEATURE_STATUSES)
    assert.deepEqual(readStatusSentence(statusSentence(from, to, 'Why.')), { from, to, reason: 'Why.' });
  assert.deepEqual(readStatusSentence(statusSentence('', 'Fixed (needs retest)', 'Why.')), { from: '(none)', to: 'Fixed (needs retest)', reason: 'Why.' });
});

test('an open question about a feature is an open question in its brief and its tasks\' briefs, and in no other', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const pay = add('feature', { name: 'Pay' }); const other = add('feature', { name: 'Search' });
  const task = add('task', { name: 'Form', feature_id: pay });
  const q = add('decision', { name: 'Which card company?', feature_id: pay });
  add('decision', { name: 'Which database?' });
  const brief = (id: string) => {
    const all = store.list({ project_id: pid }); const of = (k: string) => all.filter((e) => e.kind === k);
    return buildBrief({ project: store.get(pid), target: store.get(id), parts: of('part'), features: of('feature'), tasks: of('task'), decisions: of('decision'), links: [] });
  };
  for (const id of [pay, task]) {
    const b = brief(id);
    assert.ok(b.questions.includes('Decision still open: "Which card company?".'));
    assert.equal(b.markdown.split('Which card company?').length, 2, 'said once, not also as a decision for the whole project');
    assert.match(b.markdown, /for the whole project; it does not block this work\): "Which database\?"/);
  }
  assert.doesNotMatch(brief(other).markdown, /Which card company/);
  store.update(q, { data: { chosen: 'Blue' } }); store.approve(q);
  assert.doesNotMatch(brief(pay).questions.join(), /Which card company/);
});
