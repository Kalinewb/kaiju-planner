import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { componentCounts } from '../web/src/plural.ts';

test('component counts: singular for one, plural for none and several', () => {
  assert.equal(componentCounts(0, 0), '0 features · 0 open tasks');
  assert.equal(componentCounts(1, 1), '1 feature · 1 open task');
  assert.equal(componentCounts(2, 2), '2 features · 2 open tasks');
  assert.equal(componentCounts(3, 2), '3 features · 2 open tasks');
  assert.equal(componentCounts(1, 0), '1 feature · 0 open tasks');
  assert.equal(componentCounts(0, 1), '0 features · 1 open task');
});

test('component counts: the Dashboard and component pages use the shared wording', () => {
  for (const file of ['pages-projects.tsx', 'structure.tsx']) {
    const source = readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
    assert.ok(source.includes('{componentCounts('), file);
    assert.ok(!source.includes('} features · {'), file);
  }
});
