import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { announceAttentionChanged, onAttentionChanged } from '../web/src/attention-events.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const cardFile: string = '../web/src/question-card.tsx';
const { submitAnswer } = await import(cardFile);

test('attention events: a subscriber runs after an announcement and stops after it unsubscribes', () => {
  let calls = 0;
  const stop = onAttentionChanged(() => { calls++; });
  assert.equal(calls, 0, 'nothing runs before the announcement');
  announceAttentionChanged();
  assert.equal(calls, 1);
  announceAttentionChanged();
  assert.equal(calls, 2);
  stop();
  announceAttentionChanged();
  assert.equal(calls, 2, 'after unsubscribing nothing runs');
  stop(); // stopping twice is harmless
});

test('attention events: two subscribers both hear it, and stopping one leaves the other', () => {
  let a = 0; let b = 0;
  const stopA = onAttentionChanged(() => { a++; });
  const stopB = onAttentionChanged(() => { b++; });
  announceAttentionChanged();
  stopA();
  announceAttentionChanged();
  stopB();
  assert.deepEqual([a, b], [1, 2]);
});

test('question card: a saved answer is announced once, after it was saved', async () => {
  const steps: string[] = [];
  const saved = await submitAnswer(async (id: string, a: unknown) => { steps.push(`answer ${id} ${JSON.stringify(a)}`); return true; }, () => steps.push('announce'), 'd1', { choice: 'Yes' });
  assert.equal(saved, true);
  assert.deepEqual(steps, ['answer d1 {"choice":"Yes"}', 'announce']);
});

test('question card: an answer that was not saved is never announced', async () => {
  let announced = 0;
  assert.equal(await submitAnswer(async () => false, () => { announced++; }, 'd1', { text: 'Maybe' }), false);
  assert.equal(announced, 0);
  // A failure that throws is not announced either, and still reaches the caller.
  await assert.rejects(submitAnswer(async () => { throw new Error('offline'); }, () => { announced++; }, 'd1', { text: 'x' }), /offline/);
  assert.equal(announced, 0);
});

test('question card: the card announces through the real event, and the shell listens for it', async () => {
  let heard = 0;
  const stop = onAttentionChanged(() => { heard++; });
  await submitAnswer(async () => true, announceAttentionChanged, 'd1', { choice: 'A' });
  stop();
  assert.equal(heard, 1);
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /onAttentionChanged\(\(\) => readAgain\.current\(\)\)/);
  assert.match(app, /attn\.reload\(\)/);
});
