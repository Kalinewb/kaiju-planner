// The summary under an open test checklist says "1 check" for one check and "N checks" for any other count.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { QaItem, QaState } from '../shared/qa.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const items = (...states: QaState[]): QaItem[] => states.map((state, i) => ({ id: `i${i}`, text: `Check ${i + 1}`, state, note: '' }));

/** The words of the summary, one per line, as drawn. */
async function summary(t: TestContext, list: QaItem[]) {
  const { Summary } = await import('../web/src/qa.tsx' as string);
  const box = await draw(t, createElement(Summary, { items: list }), () => ({}));
  return box.all().filter((n) => n.nodeName === 'SPAN').map((n) => n.textContent);
}

test('the summary says "1 check" for one check', async (t) => {
  const words = await summary(t, items('todo'));
  assert.ok(words.includes('1 check'), words.join(' | '));
  assert.ok(!words.includes('1 checks'), words.join(' | '));
});

test('the summary says "2 checks" for two checks', async (t) => {
  const words = await summary(t, items('pass', 'todo'));
  assert.ok(words.includes('2 checks'), words.join(' | '));
});

test('the summary says "0 checks" for none', async (t) => {
  const words = await summary(t, []);
  assert.ok(words.includes('0 checks'), words.join(' | '));
});
