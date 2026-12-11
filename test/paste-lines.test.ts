// What a pasted list is turned into before anything is added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPasted } from '../shared/paste-lines.ts';

test('paste lines: splits on every kind of line break and trims', () => {
  for (const br of ['\n', '\r\n', '\r']) assert.deepEqual(splitPasted(`  Login ${br}Search\t${br}Export`), { lines: ['Login', 'Search', 'Export'], more: 0 });
});

test('paste lines: takes one list mark off the start of each line', () => {
  for (const mark of ['- ', '* ', '• ', '+ ', '1. ', '12) ', '[ ] ', '[x] ', '[X] ', '- [ ] ', '- [x] '])
    assert.deepEqual(splitPasted(`${mark}Login\nSearch`).lines, ['Login', 'Search'], mark);
  assert.deepEqual(splitPasted('- - twice\n1) Search').lines, ['- twice', 'Search']);
});

test('paste lines: words that only look like a mark are kept', () => {
  const lines = ['2FA login', '1.5x speed', '-5 degrees', '+1 button', '*bold* title', '2026 plan'];
  assert.deepEqual(splitPasted(lines.join('\n')).lines, lines);
});

test('paste lines: drops empty lines, bare marks and repeats', () => {
  assert.deepEqual(splitPasted('Login\n\n   \n-\n[ ]\n  LOGIN  \n- login\nSearch\n'), { lines: ['Login', 'Search'], more: 0 });
});

test('paste lines: fewer than two lines is not a list', () => {
  for (const text of ['', 'One idea', 'One idea\n', '- Same\n- same']) assert.ok(splitPasted(text).lines.length < 2, JSON.stringify(text));
});

test('paste lines: keeps the first 50 and counts the rest', () => {
  const found = splitPasted(Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join('\n'));
  assert.equal(found.lines.length, 50);
  assert.equal(found.lines[49], 'Line 50');
  assert.equal(found.more, 10);
});
