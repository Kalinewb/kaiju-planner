// The comparison behind "What changed": word by word, in the order of the form, and never of machine data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedChanges, diffWords } from '../shared/word-diff.ts';
import type { DiffPart, WordDiff } from '../shared/word-diff.ts';

const parts = (d: WordDiff): DiffPart[] => { assert.ok(Array.isArray(d), JSON.stringify(d)); return d; };
const marked = (d: WordDiff) => parts(d).map((p) => (p.op === 'same' ? p.text : p.op === 'add' ? `{+${p.text}+}` : `[-${p.text}-]`)).join('');

test('word diff: one word added', () => {
  assert.equal(marked(diffWords('water the plants daily', 'water the green plants daily')), 'water the {+green+} plants daily');
});

test('word diff: one word removed, also the first and the last', () => {
  assert.equal(marked(diffWords('water the green plants daily', 'water the plants daily')), 'water the [-green-] plants daily');
  assert.equal(marked(diffWords('please water the plants', 'water the plants')), '[-please-] water the plants');
  assert.equal(marked(diffWords('water the plants now', 'water the plants')), 'water the plants [-now-]');
});

test('word diff: a sentence replaced, with neighbouring marks merged', () => {
  const before = 'Keep the soil moist. Warn me when it is dry. Never water at noon or at night.';
  const after = 'Keep the soil moist. Send a phone message instead. Never water at noon or at night.';
  assert.equal(marked(diffWords(before, after)), 'Keep the soil moist. [-Warn me when it is dry.-] {+Send a phone message instead.+} Never water at noon or at night.');
});

test('word diff: a moved paragraph is removed in one place and added in the other', () => {
  const short = 'Warn me.';
  const long = 'The pump runs every morning and stops when the soil is wet enough.';
  const d = parts(diffWords(`${short}\n\n${long}`, `${long}\n\n${short}`));
  assert.deepEqual(d.filter((p) => p.op !== 'same'), [{ op: 'del', text: short }, { op: 'add', text: short }]);
});

test('word diff: re-wrapped lines and extra spaces are no change', () => {
  assert.deepEqual(parts(diffWords('one two three four', 'one two\nthree   four\n')), [{ op: 'same', text: 'one two\nthree   four\n' }]);
  assert.deepEqual(approvedChanges('feature', { description: 'one two three' }, { description: 'one\ntwo three' }), []);
});

test('word diff: empty to text and text to empty', () => {
  assert.deepEqual(diffWords('', 'a new line'), [{ op: 'add', text: 'a new line' }]);
  assert.deepEqual(diffWords('an old line', ''), [{ op: 'del', text: 'an old line' }]);
  assert.deepEqual(diffWords('', ''), []);
});

test('word diff: emoji and non-Latin text', () => {
  assert.equal(marked(diffWords('Полить 🌱 утром каждый день', 'Полить 🌵 утром каждый день')), 'Полить [-🌱-] {+🌵+} утром каждый день');
  assert.equal(marked(diffWords('植物 に 水 を やる', '植物 に 水 を 毎日 やる')), '植物 に 水 を {+毎日+} やる');
});

test('word diff: very long text is not compared word by word', () => {
  const long = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
  assert.deepEqual(diffWords(long(501, 'a'), `${long(500, 'a')} end`), { tooLong: true });
  assert.ok(Array.isArray(diffWords(long(500, 'a'), `${long(499, 'a')} end`)), 'exactly the limit is still compared');
  // The same words are never too long.
  assert.ok(Array.isArray(diffWords(long(900, 'a'), long(900, 'a').replaceAll(' ', '\n'))));
});

test('word diff: more than half the words changed means rewritten, half does not', () => {
  assert.deepEqual(diffWords('one two three four', 'one five six seven'), { rewritten: true });
  assert.ok(Array.isArray(diffWords('one two three four', 'one two six seven')));
  const [c] = approvedChanges('feature', { description: 'one two three four' }, { description: 'five six seven eight' });
  assert.deepEqual([c.type, c.parts, c.before, c.after], ['text', undefined, 'one two three four', 'five six seven eight']);
});

test('approved changes: form order, name kept, origin and identical fields left out', () => {
  const approved = { name: 'Dark mode', description: 'Easy on the eyes', behavior: 'Same', priority: 'Low', origin: 'owner' };
  const data = { origin: 'ai', priority: 'High', behavior: 'Same', description: 'Easy on tired eyes', name: 'Night mode' };
  const changes = approvedChanges('feature', approved, data);
  assert.deepEqual(changes.map((c) => [c.key, c.label, c.type]), [
    ['name', 'Feature name', 'text'], ['description', 'Description', 'text'], ['priority', 'Priority', 'value']]);
});

test('approved changes: choices, links, dates and ids are values, never compared word by word', () => {
  for (const [kind, key] of [['feature', 'part_id'], ['feature', 'priority'], ['decision', 'decided_on'], ['brief', 'source_id']]) {
    const [c] = approvedChanges(kind, { [key]: 'a-1' }, { [key]: 'b-2' });
    assert.deepEqual([c.type, c.parts], ['value', undefined], key);
  }
});

test('approved changes: hidden fields are only said to have changed', () => {
  for (const [kind, key] of [['page', 'elements'], ['qa', 'items'], ['qa', 'runs'], ['brief', 'questions'], ['shot', 'file']]) {
    const [c] = approvedChanges(kind, { [key]: '[{"a":1}]' }, { [key]: '[{"a":2}]' });
    assert.deepEqual([c.type, c.parts], ['hidden', undefined], key);
  }
});

test('approved changes: an unknown kind has none', () => {
  assert.deepEqual(approvedChanges('constructor', { a: '1' }, { a: '2' }), []);
});
