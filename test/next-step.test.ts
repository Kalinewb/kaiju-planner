import test from 'node:test';
import assert from 'node:assert/strict';
import { doneKey, flagSet, hiddenKey, nextSteps, setFlag } from '../web/src/next-step.ts';

type Input = Parameters<typeof nextSteps>[0];
const feature = (id: string, status = 'Idea', approved = false) => ({ id, status, approved: approved ? { name: id } : null });
const run = (input: Partial<Input> = {}) => nextSteps({ projectApproved: true, features: [], briefs: [], tokens: [], ...input });
const doneIds = (input: Partial<Input>) => run(input).steps.filter((s) => s.done).map((s) => s.id);

test('next step: an unapproved project starts at step 1', () => {
  const r = run({ projectApproved: false });
  assert.equal(r.steps.length, 5);
  assert.equal(r.index, 1);
  assert.equal(r.next?.title, 'Approve what the project is');
  assert.deepEqual(r.next?.action, { to: 'definition' });
  assert.equal(r.done, false);
});

test('next step: an approved project with no features is on step 2, which opens Quick add', () => {
  const r = run();
  assert.equal(r.index, 2);
  assert.equal(r.next, r.steps[1]);
  assert.equal(r.next?.title, 'Write down your first idea');
  assert.deepEqual(r.next?.action, { quickAdd: true });
});

test('next step: a Rejected feature alone does not tick step 2, a name-only unapproved one does', () => {
  assert.equal(run({ features: [feature('a', 'Rejected')] }).index, 2);
  const r = run({ features: [feature('a')] });
  assert.equal(r.steps[1].done, true);
  assert.equal(r.index, 3);
});

test('next step: step 3 opens the first unapproved feature, never a Rejected one', () => {
  assert.deepEqual(run({ features: [feature('r', 'Rejected'), feature('a'), feature('b')] }).next?.action, { to: 'features/a' });
  assert.deepEqual(run({ features: [feature('r', 'Rejected')] }).steps[2].action, { to: 'features' });
});

test('next step: with an approved feature and no brief, step 4 opens that feature', () => {
  const r = run({ features: [feature('r', 'Rejected', true), feature('a'), feature('b', 'Planned', true)] });
  assert.equal(r.index, 4);
  assert.deepEqual(r.next?.action, { to: 'features/b' });
  assert.equal(r.next?.why, 'Open a feature, press Generate brief, then Save draft or Approve this brief.');
  assert.deepEqual(run().steps[3].action, { to: 'features' });
});

test('next step: a Draft brief and an Approved brief both tick step 4', () => {
  for (const status of ['Draft', 'Approved']) assert.deepEqual(doneIds({ projectApproved: false, briefs: [{ status }] }), ['save-brief'], status);
});

test('next step: only a token that has been used ticks step 5', () => {
  assert.deepEqual(doneIds({ projectApproved: false, tokens: [{ last_used: null }] }), []);
  assert.deepEqual(doneIds({ projectApproved: false, tokens: [{ last_used: null }, { last_used: '2026-12-11' }] }), ['connect']);
  const last = run().steps[4];
  assert.equal(last.title, 'Connect Claude Code');
  assert.equal(last.why, 'Connect Claude Code so it can read your plans, using Settings.');
  assert.deepEqual(last.action, { to: '/settings' });
});

const everything: Partial<Input> = { features: [feature('a', 'Planned', true)], briefs: [{}], tokens: [{ last_used: '2026-12-11' }] };

test('next step: with every step done there is no next one', () => {
  const r = run(everything);
  assert.equal(r.next, null);
  assert.equal(r.index, null);
  assert.equal(r.done, true);
});

test('next step: steps done out of order still give the first one not done', () => {
  const r = run({ ...everything, projectApproved: false });
  assert.equal(r.index, 1);
  assert.deepEqual(r.steps.map((s) => s.done), [false, true, true, true, true]);
});

test('next step: titles and reasons are plain sentence case, with no ids and no "token"', () => {
  for (const s of run({ features: [feature('f-123')] }).steps) {
    for (const text of [s.title, s.why]) {
      assert.doesNotMatch(text, /token|f-123|[0-9a-f]{8}-/i, text);
      // Capitals only start a sentence or name something: Claude Code, Settings and the buttons on screen.
      const rest = text.replace(/Claude Code|Generate brief|Save draft|Approve this brief|Settings/g, 'x');
      assert.doesNotMatch(rest, /[^.] [A-Z]/, text);
    }
  }
});

test('next step: flags are saved per project', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } };
  assert.equal(hiddenKey('p1'), 'kaiju-next-step-hidden:p1');
  assert.equal(doneKey('p1'), 'kaiju-next-step-done:p1');
  assert.equal(flagSet(storage, hiddenKey('p1')), false);
  assert.equal(setFlag(storage, hiddenKey('p1')), true);
  assert.equal(saved.get('kaiju-next-step-hidden:p1'), '1');
  assert.equal(flagSet(storage, hiddenKey('p1')), true);
  assert.equal(flagSet(storage, hiddenKey('p2')), false);
});

test('next step: storage that throws never breaks the page', () => {
  const broken = () => { throw new Error('blocked'); };
  const storage = { getItem: broken, setItem: broken };
  assert.equal(flagSet(storage, 'k'), false);
  assert.equal(setFlag(storage, 'k'), false);
});
