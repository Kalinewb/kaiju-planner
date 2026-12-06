// Ask Claude Code from a question: what can be asked about each kind of question, and what the requests say.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFor } from '../shared/chatView.ts';
import { QUICK_ASKS, quickAsksFor } from '../shared/quickAsks.ts';
import { assertBefore } from './text-order.ts';

const card = (status: string, data: Record<string, string> = {}) =>
  cardFor({ id: 'd', kind: 'decision', title: 'Layout', status, created_at: '2026-01-01T00:00:00.000Z', data: { question: 'Which layout?', options: 'Simple\nFull', ...data } });

const BOTH = [QUICK_ASKS.suggest, QUICK_ASKS.explain];

test('quick asks: the labels are the two the owner sees', () => {
  assert.deepEqual([QUICK_ASKS.suggest.label, QUICK_ASKS.explain.label], ['Suggest an answer', 'Explain it more simply']);
});

test('quick asks: a question with no suggestion offers both, a suggested one only the explanation, an answered one nothing', () => {
  const noButtons = card('Not decided', { options: Array.from({ length: 9 }, (_, i) => `Option ${i + 1}`).join('\n') });
  assert.equal(noButtons?.buttons, false);
  const fixtures = [
    ['not decided, nothing chosen', card('Not decided'), BOTH],
    ['not decided, chosen', card('Not decided', { chosen: 'Full' }), []],
    ['proposed, nothing chosen', card('Proposed'), BOTH],
    ['proposed, chosen', card('Proposed', { chosen: 'Full' }), [QUICK_ASKS.explain]],
    ['answered', { type: 'answered', state: 'answered', chosen: 'Full' } as const, []],
    ['no buttons', noButtons, BOTH],
  ] as const;
  for (const [name, entry, asks] of fixtures) assert.deepEqual(quickAsksFor(entry), asks, name);
});

test('quick asks: each request is short plain words with no tool names', () => {
  for (const { text } of Object.values(QUICK_ASKS)) {
    assert.ok(text.length <= 320, `${text.length} characters`);
    assert.ok(text.endsWith('.'), text);
    assert.doesNotMatch(text, /kaiju_/);
  }
});

test('quick asks: the suggestion asks for the comment before any change to the question', () => {
  assertBefore(QUICK_ASKS.suggest.text, 'comment', 'Proposed');
  assertBefore(QUICK_ASKS.suggest.text, 'Proposed', 'chosen');
});
