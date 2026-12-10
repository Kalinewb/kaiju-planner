// A roadmap phase follows the one progress rule: features done of all features that are not Rejected. Tasks are counted apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Entity } from '../shared/schema.ts';
import { phaseProgress } from '../shared/progress.ts';

const list = (...statuses: string[]) => statuses.map((status) => ({ status }) as Entity);

test('Phase progress: tasks do not move the bar and are stated apart', () => {
  const p = phaseProgress(list('Completed', 'Approved'), list('Completed', 'Completed', 'Completed'));
  assert.equal(p.progress, 50);
  assert.equal(p.text, '1 of 2 features done · 3 of 3 tasks done');
});

test('Phase progress: Rejected features are not counted', () => {
  const p = phaseProgress(list('Completed', 'Rejected', 'Rejected'), []);
  assert.equal(p.features, 1);
  assert.equal(p.progress, 100);
  assert.equal(p.text, '1 of 1 feature done');
});

test('Phase progress: a phase with tasks but no features says so', () => {
  for (const features of [[], list('Rejected')]) {
    const p = phaseProgress(features, list('Backlog'));
    assert.equal(p.features, 0);
    assert.equal(p.progress, 0);
    assert.equal(p.text, 'No features yet · 0 of 1 task done');
  }
});

test('Phase progress: an empty phase says nothing is planned', () => {
  for (const features of [[], list('Rejected')]) assert.equal(phaseProgress(features, []).text, 'Nothing planned in this phase yet.');
});
