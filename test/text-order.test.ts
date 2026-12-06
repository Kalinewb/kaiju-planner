import test from 'node:test';
import assert from 'node:assert/strict';
import { assertBefore } from './text-order.ts';

test('assertBefore passes when both texts are there in order', () => {
  assertBefore('one two', 'one', 'two');
  assertBefore('one two one', 'one', 'two');
});

test('assertBefore fails when the first text is missing', () => {
  assert.throws(() => assertBefore('two', 'one', 'two', 'the order'), /the order: missing "one"/);
});

test('assertBefore fails when the second text is missing', () => {
  assert.throws(() => assertBefore('one', 'one', 'two'), /missing "two"/);
});

test('assertBefore fails when both texts are missing', () => {
  assert.throws(() => assertBefore('', 'one', 'two'), /missing "one"/);
});

test('assertBefore fails when the texts are out of order or start at the same place', () => {
  assert.throws(() => assertBefore('two one', 'one', 'two'), /"one" should come before "two"/);
  assert.throws(() => assertBefore('one', 'one', 'one'), /should come before/);
});
