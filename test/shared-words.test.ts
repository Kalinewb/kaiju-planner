// Words shared from another app become the name of an idea and its details (shared/shared-words.ts). Pure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DETAILS_FIELD, NAME_MAX, cutAtWord, ideaFromShared } from '../shared/shared-words.ts';

test('shared words: a title alone is the name, with nothing more to say', () => {
  assert.deepEqual(ideaFromShared({ title: 'Spice rack' }), { name: 'Spice rack', details: '' });
});

test('shared words: text alone is the name when it is one short line', () => {
  assert.deepEqual(ideaFromShared({ text: '  Try a spice rack  ' }), { name: 'Try a spice rack', details: '' });
});

test('shared words: a link alone is the name', () => {
  assert.deepEqual(ideaFromShared({ url: 'https://example.com/rack' }), { name: 'https://example.com/rack', details: '' });
});

test('shared words: a link that is already inside the text is not said again', () => {
  const r = ideaFromShared({ text: 'Worth a look https://example.com/rack', url: 'https://example.com/rack' });
  assert.deepEqual(r, { name: 'Worth a look https://example.com/rack', details: '' });
});

test('shared words: a link that is not in the text is kept in the details, after the title and the text', () => {
  const r = ideaFromShared({ title: 'Spice rack', text: 'Worth a look', url: 'https://example.com/rack' });
  assert.deepEqual(r, { name: 'Spice rack', details: 'Spice rack\n\nWorth a look\n\nhttps://example.com/rack' });
});

test('shared words: a title the text starts with is not said twice', () => {
  const r = ideaFromShared({ title: 'Spice rack', text: 'Spice rack: wall mounted, fits 12 jars' });
  assert.deepEqual(r, { name: 'Spice rack', details: 'Spice rack: wall mounted, fits 12 jars' });
});

test('shared words: a title that is the whole text leaves no details', () => {
  assert.deepEqual(ideaFromShared({ title: 'Spice rack', text: 'Spice rack' }), { name: 'Spice rack', details: '' });
});

test('shared words: the name is the title, else the first line with words, else the link', () => {
  assert.equal(ideaFromShared({ title: 'A', text: 'B', url: 'C' }).name, 'A');
  assert.equal(ideaFromShared({ title: '   ', text: '\n\n  Second line first\nthird', url: 'C' }).name, 'Second line first');
  assert.equal(ideaFromShared({ title: '', text: ' \n ', url: 'https://example.com' }).name, 'https://example.com');
});

test('shared words: blank values make nothing', () => {
  assert.deepEqual(ideaFromShared({}), { name: '', details: '' });
  assert.deepEqual(ideaFromShared({ title: ' ', text: '\n', url: '\t' }), { name: '', details: '' });
});

test('shared words: several lines are kept word for word in the details, and the first line is the name', () => {
  const text = 'Shopping\n- rice\n- beans\n\n  - tea';
  const r = ideaFromShared({ text });
  assert.equal(r.name, 'Shopping');
  assert.equal(r.details, text);
});

test('shared words: a long first line is cut at a word, and everything is still in the details', () => {
  const line = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const r = ideaFromShared({ text: line });
  assert.ok(r.name.length <= NAME_MAX);
  assert.ok(line.startsWith(r.name));
  assert.ok(line[r.name.length] === ' ', 'the cut falls between two words');
  assert.equal(r.details, line);
});

test('shared words: one word longer than the limit is cut at the limit', () => {
  assert.equal(cutAtWord('x'.repeat(300)).length, NAME_MAX);
});

test('shared words: a cut never splits an emoji', () => {
  const name = cutAtWord('a'.repeat(NAME_MAX - 1) + '😀 and more');
  assert.ok(!/[\ud800-\udbff]$/.test(name), 'no half of a pair at the end');
  assert.equal(name, 'a'.repeat(NAME_MAX - 1));
  assert.equal(cutAtWord('😀'.repeat(100)).length, 120);
  assert.equal(ideaFromShared({ title: 'Picnic 🧺 🥪' }).name, 'Picnic 🧺 🥪');
});

test('shared words: spaces and line breaks inside a name become one space', () => {
  assert.equal(ideaFromShared({ title: 'Spice \n  rack' }).name, 'Spice rack');
});

test('shared words: where details go for each kind', () => {
  assert.deepEqual(DETAILS_FIELD, { feature: 'description', task: 'description', issue: 'problem' });
});
