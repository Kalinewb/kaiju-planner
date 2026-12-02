// A past QA run is described in words, not only symbols: each number has its word, and parts that are 0 are left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWords } from '../shared/qa.ts';

const run = (pass: number, fail: number, skip: number, total: number) => ({ pass, fail, skip, total });

test('all zeros still says how many checks there were', () => {
  assert.equal(runWords(run(0, 0, 0, 0)), 'of 0 checks');
});
test('every part present', () => {
  assert.equal(runWords(run(3, 1, 2, 6)), '3 passed, 1 failed, 2 skipped, of 6 checks');
});
test('one check is singular', () => {
  assert.equal(runWords(run(1, 0, 0, 1)), '1 passed, of 1 check');
  assert.equal(runWords(run(0, 0, 0, 1)), 'of 1 check');
});
test('parts that are 0 are left out', () => {
  assert.equal(runWords(run(0, 2, 0, 5)), '2 failed, of 5 checks');
  assert.equal(runWords(run(4, 0, 1, 5)), '4 passed, 1 skipped, of 5 checks');
  assert.equal(runWords(run(0, 0, 3, 3)), '3 skipped, of 3 checks');
});
