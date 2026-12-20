// The open-question count in an unfinished brief reads naturally: "There is 1 open question", "There are 2 open questions".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';

function brief(approveFeature: boolean) {
  const store = new Store(openDb(':memory:'));
  // The project is never approved: that is one open question.
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  const fid = store.create({
    kind: 'feature', project_id: pid,
    data: { name: 'Alerts', description: 'Send alerts', expected_result: 'An alert arrives', requirements: 'Send one email', acceptance: 'The email arrives', testing_plan: 'Send a test email' },
  }).id;
  // An unapproved feature is a second one; an approved, fully filled one adds none.
  if (approveFeature) store.approve(fid);
  const all = store.list({ project_id: pid });
  return buildBrief({
    project: store.get(pid), target: store.get(fid), parts: [], features: all.filter((e) => e.kind === 'feature'),
    tasks: [], decisions: [], links: store.links(pid),
  });
}

test('one open question is worded in the singular', () => {
  const b = brief(true);
  assert.equal(b.questions.length, 1);
  assert.ok(b.markdown.includes('There is 1 open question in "Questions Before Implementation"'), b.markdown.split('\n')[2]);
  assert.ok(!b.markdown.includes('open questions'));
  assert.ok(!b.markdown.includes('(s)'));
  assert.ok(b.markdown.includes('NOT COMPLETE'));
});

test('two open questions are worded in the plural', () => {
  const b = brief(false);
  assert.equal(b.questions.length, 2);
  assert.ok(b.markdown.includes('There are 2 open questions in "Questions Before Implementation"'), b.markdown.split('\n')[2]);
  assert.ok(!b.markdown.includes('(s)'));
  assert.ok(b.markdown.includes('NOT COMPLETE'));
});
