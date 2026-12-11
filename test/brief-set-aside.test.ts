// A feature the owner rejected or put on hold is never handed to Claude Code as work to build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';
import { FEATURE_STATUSES } from '../shared/schema.ts';

function setup(status: string, approve = true) {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  store.approve(pid);
  const feature = store.create({ kind: 'feature', project_id: pid, data: {
    name: 'Pay', description: 'SECRET-description', expected_result: 'SECRET-result', behavior: 'SECRET-behaviour',
    requirements: 'SECRET-requirement', acceptance: 'SECRET-acceptance', testing_plan: 'SECRET-testing',
    docs_notes: 'SECRET-docs', must_not_change: 'SECRET-keep',
  } });
  if (approve) store.approve(feature.id);
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'SECRET-task', feature_id: feature.id, acceptance: 'SECRET-task-acceptance' } });
  const brief = (id: string) => {
    const all = store.list({ project_id: pid });
    // The status is set on the record handed in, so every status can be tried without walking the workflow.
    const features = all.filter((e) => e.kind === 'feature').map((f) => ({ ...f, status }));
    const target = features.find((f) => f.id === id) ?? store.get(id);
    return buildBrief({ project: store.get(pid), target, parts: [], features, tasks: all.filter((e) => e.kind === 'task'), decisions: [], links: [] });
  };
  return { brief, feature: feature.id, task: task.id };
}

// Sections 3 to 13 are what Claude Code builds from; what follows them is questions and labelled context.
const instructions = (markdown: string) => markdown.slice(markdown.indexOf('## 3.'), markdown.indexOf('## 14.'));
const question = (status: string) => `The feature "Pay" is marked ${status}. Do not build it until the owner says so. To allow it, the owner changes its status in Features.`;

test('brief: a rejected feature, and a task under it, give no instructions', () => {
  for (const approve of [true, false]) {
    const s = setup('Rejected', approve);
    for (const id of [s.feature, s.task]) {
      const b = s.brief(id);
      assert.equal(b.complete, false);
      assert.equal(b.questions[0], question('Rejected'));
      assert.match(b.markdown, /NOT COMPLETE/);
      assert.doesNotMatch(instructions(b.markdown), /SECRET/);
      assert.match(instructions(b.markdown), /## 4\. Approved requirements \(instructions\)\n\n_This feature is marked Rejected/);
    }
  }
});

test('brief: a feature on hold keeps its approved content, with the question first', () => {
  const s = setup('On hold');
  for (const id of [s.feature, s.task]) {
    const b = s.brief(id);
    assert.equal(b.complete, false);
    assert.deepEqual(b.questions, [question('On hold')]);
    assert.match(instructions(b.markdown), /- SECRET-requirement/);
  }
});

test('brief: no other status asks that question', () => {
  for (const status of FEATURE_STATUSES.filter((x) => x !== 'Rejected' && x !== 'On hold')) {
    const s = setup(status);
    for (const id of [s.feature, s.task]) {
      const b = s.brief(id);
      assert.equal(b.complete, true, `${status}: ${b.questions.join('; ')}`);
      assert.match(instructions(b.markdown), /- SECRET-requirement/);
    }
  }
});
