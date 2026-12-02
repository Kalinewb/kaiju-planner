// New users see neutral words on the Structure page, not the owner's plugin vocabulary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KINDS, PART_TYPES } from '../shared/schema.ts';

const structure = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('structure.tsx has no plugin words in its help, empty state, default type or quick-add buttons', () => {
  assert.doesNotMatch(structure, /plugin/i);
  assert.doesNotMatch(structure, /Subplugin|Addon/);
});

test('the part kind help texts do not name plugins', () => {
  const part = KINDS.part;
  const text = [part.help, ...part.fields.map((f) => f.help ?? '')].join('\n');
  assert.doesNotMatch(text, /plugin/i);
});

test('PART_TYPES starts neutral and keeps every earlier value', () => {
  assert.notEqual(PART_TYPES[0], 'Plugin');
  for (const t of ['Plugin', 'Subplugin', 'Addon', 'Integration', 'Module', 'Library', 'Group']) assert.ok(PART_TYPES.includes(t), t);
});

test('the README Structure heading does not say plugins', () => {
  const heading = readme.split('\n').find((l) => /^#+ Structure/.test(l)) ?? '';
  assert.ok(heading, 'a Structure heading exists');
  assert.doesNotMatch(heading, /plugin/i);
});
