// The "write your answer" button of a question card: it says "Or" only when there are answers to choose, and it and
// "Open the full question" look pressable (a border and the link colour) at least 44 px high.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const cardPath: string = '../web/src/question-card.tsx';
const { QuestionCard } = await import(cardPath);

const base = { type: 'card', decision_id: 'd1', title: 'Which layout?', question: 'Pick one.', buttons: true, state: 'waiting', chosen: '', at: '2026-12-01T10:00:00.000Z' };
const draw = (options: string[]) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QuestionCard, { card: { ...base, options }, pid: 'p1', showOpenLink: true }) as never));
const tag = (html: string, label: string) => html.match(new RegExp(`<(?:button|a) [^>]*>${label}</`))?.[0] ?? '';

test('with answers to choose the button says "Or write your answer…"', () => {
  const html = draw(['Simple chat', 'Full form']);
  assert.ok(tag(html, 'Or write your answer…'));
  assert.doesNotMatch(html, />Write your answer…</);
});

test('with no answers to choose the button does not start with "Or"', () => {
  const html = draw([]);
  assert.ok(tag(html, 'Write your answer…'));
  assert.doesNotMatch(html, /Or write your answer/);
});

test('both the write button and the full-question link look pressable and are 44 px high', () => {
  for (const options of [[], ['Simple chat']]) {
    const html = draw(options);
    const write = tag(html, options.length ? 'Or write your answer…' : 'Write your answer…');
    const open = tag(html, 'Open the full question');
    for (const el of [write, open]) {
      assert.match(el, /border border-line/);
      assert.match(el, /text-accent/);
      assert.match(el, /min-h-11/);
    }
    assert.match(write, /w-full sm:w-auto/);
    assert.match(open, /pointer-coarse:min-h-11/);
  }
});
