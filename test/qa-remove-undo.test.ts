import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeCheck, restoreCheck } from '../shared/qa.ts';
import type { QaItem } from '../shared/qa.ts';

const list: QaItem[] = [
  { id: 'a', text: 'One', state: 'pass', note: '' },
  { id: 'b', text: 'Two', state: 'fail', note: 'Broke on save · Issue created' },
  { id: 'c', text: 'Three', state: 'skip', note: 'later' },
];

test('removing then restoring gives back the exact list, in order, with the note', () => {
  for (const it of list) {
    const r = removeCheck(list, it.id)!;
    assert.equal(r.items.length, 2);
    assert.ok(!r.items.some((i) => i.id === it.id));
    assert.deepEqual(restoreCheck(r.items, r.removed), list);
  }
});

test('removing a check that is not there changes nothing', () => {
  assert.equal(removeCheck(list, 'zzz'), undefined);
});

test('restoring does not change the list it was given, and never adds a check twice', () => {
  const r = removeCheck(list, 'b')!;
  const copy = JSON.parse(JSON.stringify(r.items));
  const back = restoreCheck(r.items, r.removed);
  assert.deepEqual(r.items, copy);
  assert.equal(restoreCheck(back, r.removed), back);
});

test('restoring into a list that changed since puts the check at its place or last', () => {
  const r = removeCheck(list, 'c')!;
  assert.deepEqual(restoreCheck([], r.removed), [list[2]]);
  const r2 = removeCheck(list, 'b')!;
  const extra: QaItem = { id: 'd', text: 'Four', state: 'todo', note: '' };
  assert.deepEqual(restoreCheck([...r2.items, extra], r2.removed).map((i) => i.id), ['a', 'b', 'c', 'd']);
});

test('qa.tsx shows "Check removed." with Undo and keeps the button label', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'qa.tsx'), 'utf8');
  assert.match(src, /toast\('Check removed\.', \{ action: \{ label: 'Undo'/);
  assert.match(src, /restoreCheck\(/);
  assert.match(src, /aria-label="Remove check"[^>]*onClick=\{\(\) => removeOne\(/);
});
