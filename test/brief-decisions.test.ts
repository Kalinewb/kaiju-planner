// Only open decisions about the work are a brief's questions; others never block it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  store.approve(pid);
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data });
  const app = add('part', { name: 'Shop' });
  const screen = add('part', { name: 'Checkout', parent_id: app.id });
  const other = add('part', { name: 'Reports' });
  const feature = add('feature', {
    name: 'Pay', part_id: screen.id, description: 'Pay for the basket', expected_result: 'Paid',
    requirements: 'Take card payments', acceptance: 'A receipt appears', testing_plan: 'Pay once',
  });
  store.approve(feature.id);
  const task = add('task', { name: 'Card form', feature_id: feature.id });
  const link = (from: string, to: string, source: 'user' | 'ai' = 'user') =>
    store.addLink({ project_id: pid, from_id: from, to_id: to, type: 'related', source });
  const brief = (id: string) => {
    const all = store.list({ project_id: pid });
    return buildBrief({
      project: store.get(pid), target: store.get(id),
      parts: all.filter((e) => e.kind === 'part'), features: all.filter((e) => e.kind === 'feature'),
      tasks: all.filter((e) => e.kind === 'task'), decisions: all.filter((e) => e.kind === 'decision'), links: store.links(pid),
    });
  };
  return { store, add, link, brief, app, screen, other, feature, task };
}

const asked = (b: { questions: string[] }) => b.questions.filter((q) => q.startsWith('Decision still open'));
const context = (b: { markdown: string }) => b.markdown.split('## Suggestions and unapproved information (context only)')[1];

test('brief: a decision on the feature\'s component is a question', () => {
  const s = setup();
  s.add('decision', { name: 'Which card company?', part_id: s.screen.id });
  for (const id of [s.feature.id, s.task.id]) {
    const b = s.brief(id);
    assert.deepEqual(asked(b), ['Decision still open: "Which card company?".']);
    assert.equal(b.complete, false);
  }
});

test('brief: whole-project and containing-component decisions are context, others are left out', () => {
  const s = setup();
  s.add('decision', { name: 'Which database?' });
  s.add('decision', { name: 'Which layout?', part_id: s.app.id });
  s.add('decision', { name: 'Which chart?', part_id: s.other.id });
  const b = s.brief(s.feature.id);
  assert.deepEqual(asked(b), []);
  assert.equal(b.complete, true, b.questions.join('; '));
  assert.match(context(b), /whole project; it does not block this work\): "Which database\?"/);
  assert.match(context(b), /contains this one; it does not block this work\): "Which layout\?"/);
  assert.doesNotMatch(b.markdown, /Which chart/);
});

test('brief: a decision linked to the feature or one of its tasks is a question, either way round', () => {
  const s = setup();
  const a = s.add('decision', { name: 'Keep cards?', part_id: s.other.id });
  const c = s.add('decision', { name: 'Which form?' });
  s.link(a.id, s.feature.id);
  s.link(s.task.id, c.id);
  for (const id of [s.feature.id, s.task.id]) {
    const b = s.brief(id);
    assert.equal(asked(b).length, 2);
    assert.doesNotMatch(context(b), /Keep cards|Which form/);
    assert.doesNotMatch(b.markdown, /deleted or is in the Trash/);
  }
  assert.match(s.brief(s.feature.id).markdown, /- Decision: Keep cards\?/);
});

test('brief: a link that is not confirmed does not make a question', () => {
  const s = setup();
  const d = s.add('decision', { name: 'Send receipts by post?', part_id: s.other.id });
  s.link(s.feature.id, d.id, 'ai');
  const b = s.brief(s.feature.id);
  assert.deepEqual(asked(b), []);
  assert.match(context(b), /link is not confirmed; it does not block this work\): "Send receipts by post\?"/);
});

test('brief: a settled decision is neither a question nor listed as open', () => {
  const s = setup();
  const d = s.add('decision', { name: 'Old choice', part_id: s.screen.id });
  s.store.setStatus(d.id, 'Rejected');
  const b = s.brief(s.feature.id);
  assert.deepEqual(asked(b), []);
  assert.doesNotMatch(b.markdown, /Open decision/);
});

test('brief: with no component, decisions for the whole project are not questions', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Search' });
  s.add('decision', { name: 'Which database?' });
  const b = s.brief(f.id);
  assert.deepEqual(asked(b), []);
  assert.match(context(b), /Which database/);
});
