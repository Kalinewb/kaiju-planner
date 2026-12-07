// "Not sure? Ask Claude Code" under a waiting question: the row, what a tap sends, and a question card that is
// exactly as before while the feature is off.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { QUICK_ASKS } from '../shared/quickAsks.ts';
import { FakeNode, draw } from './fake-page.ts';
import { assertBefore } from './text-order.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const cardPath: string = '../web/src/question-card.tsx';
const asksPath: string = '../web/src/quick-asks.tsx';
const uiPath: string = '../web/src/ui.tsx';
const errorPath: string = '../web/src/error-screen.tsx';
const lazyPath: string = '../web/src/lazy-page.tsx';
const { QuestionCard } = await import(cardPath);
const { QuickAsks, askClaude } = await import(asksPath);
const { fmtDate } = await import(uiPath);
const { CrashCatcher } = await import(errorPath);
const { lazyPage } = await import(lazyPath);

/** Markup of the card as it was before the quick requests, with `{DATE}` for the date as this computer writes it. */
const BEFORE: Record<string, { entry: { at: string; type: string; state: string }; html: string }> = JSON.parse(readFileSync(new URL('./fixtures/question-card.json', import.meta.url), 'utf8'));
const { waiting, suggested, answered } = BEFORE;
const markup = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, el as never));
const row = (entry: unknown) => markup(createElement(QuickAsks, { card: entry }));

test('quick asks: the heading, then the labels in order, each at least 44 px high and full width on a phone', () => {
  const html = row(waiting.entry);
  assertBefore(html, 'Not sure? Ask Claude Code', QUICK_ASKS.suggest.label);
  assertBefore(html, QUICK_ASKS.suggest.label, QUICK_ASKS.explain.label);
  const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 2);
  for (const b of buttons) assert.match(b, /min-h-11 w-full sm:w-auto/);
  assert.match(html, /flex-col gap-2 sm:flex-row/);
  assert.doesNotMatch(html, /Quick answers|role="status"/);
});

test('quick asks: a suggested question only offers the simpler explanation, an answered one nothing', () => {
  const html = row(suggested.entry);
  assert.match(html, />Explain it more simply<\/button>/);
  assert.doesNotMatch(html, /Suggest an answer/);
  assert.equal(row(answered.entry), '');
});

test('askClaude: sends the request as text, says nothing in a toast, and reports success', async () => {
  const sent: unknown[] = []; const toasts: unknown[] = [];
  const ok = await askClaude('d1', QUICK_ASKS.suggest.text, { send: async (...a: unknown[]) => { sent.push(a); }, toast: (...a: unknown[]) => { toasts.push(a); } });
  assert.equal(ok, true);
  assert.deepEqual(sent, [['d1', { text: QUICK_ASKS.suggest.text }]]);
  assert.equal(toasts.length, 0);
});

test('askClaude: a failure shows one plain toast that says what to do, and reports it', async () => {
  const toasts: unknown[][] = [];
  const ok = await askClaude('d1', QUICK_ASKS.explain.text, { send: async () => { throw new Error('The planner did not answer.'); }, toast: (...a: unknown[]) => { toasts.push(a); } });
  assert.equal(ok, false);
  assert.deepEqual(toasts, [['Your request was not sent. The planner did not answer. Check your connection, then try again.', { tone: 'bad' }]]);
});

test('quick asks never counts as answering', () => {
  const source = readFileSync(new URL(asksPath, import.meta.url), 'utf8');
  assert.doesNotMatch(source, /saveAnswer|submitAnswer|announceAttentionChanged/);
});

const buttonsIn = (box: FakeNode) => box.all().filter((n) => n.nodeName === 'BUTTON');
/** Taps the button the way React would, and lets the request finish. */
async function tap(button: FakeNode) {
  const props = Object.entries(button).find(([k]) => k.startsWith('__reactProps'))![1] as { onClick: () => void };
  await act(async () => { props.onClick(); await new Promise((r) => setTimeout(r, 5)); });
}
async function drawRow(t: TestContext, answer: () => unknown) {
  let asked = 0;
  const box = await draw(t, createElement(QuickAsks, { card: waiting.entry, onSent: () => { asked++; } }), answer);
  return { box, asked: () => asked };
}

test('quick asks: after a send the buttons make way for the "Sent" line and the page is told once', async (t) => {
  const urls: string[] = [];
  const { box, asked } = await drawRow(t, () => ({}));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { urls.push(url); return new Response('{}'); }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await tap(buttonsIn(box)[0]);
  assert.deepEqual(urls, ['/api/entities/d1/answer']);
  const status = box.all().find((n) => n.attributes.role === 'status');
  assert.equal(status?.textContent, 'Sent. Claude Code answers here the next time it reads Chat.');
  assert.equal(buttonsIn(box).length, 0);
  assert.equal(asked(), 1);
});

test('quick asks: after a failed send the buttons stay for another try', async (t) => {
  const { box, asked } = await drawRow(t, () => ({}));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await tap(buttonsIn(box)[0]);
  assert.equal(buttonsIn(box).length, 2);
  assert.ok(!box.all().some((n) => n.attributes.role === 'status'));
  assert.equal(asked(), 0);
});

test('question card: with quick omitted or off the markup is exactly as before', () => {
  assert.deepEqual(Object.keys(BEFORE), ['waiting', 'suggested', 'answered', 'no buttons']);
  for (const [name, { entry, html }] of Object.entries(BEFORE)) {
    const expected = html.replaceAll('{DATE}', fmtDate(entry.at));
    for (const props of [{}, { quick: false }]) {
      const got = markup(createElement(QuestionCard, { card: entry, pid: 'p1', showOpenLink: true, ...props }));
      assert.equal(got, expected, name);
      assert.doesNotMatch(got, /Not sure\?/);
    }
  }
});

test('question card: with quick on, a waiting question ends with the row and an answered one does not', async (t) => {
  const card = (entry: unknown) => createElement(MemoryRouter, null, createElement(QuestionCard, { card: entry, pid: 'p1', showOpenLink: true, quick: true }));
  const open = await draw(t, card(waiting.entry), () => ({}));
  await act(async () => new Promise((r) => setTimeout(r, 5)));
  assert.match(open.textContent, /Not sure\? Ask Claude CodeSuggest an answerExplain it more simply$/);
  const done = await draw(t, card(answered.entry), () => ({}));
  await act(async () => new Promise((r) => setTimeout(r, 5)));
  assert.doesNotMatch(done.textContent, /Not sure\?/);
});

test('question card: the row is loaded only through lazyPage, inside a boundary that shows nothing', () => {
  const source = readFileSync(new URL(cardPath, import.meta.url), 'utf8');
  assert.ok(source.includes("lazyPage(() => import('./quick-asks.tsx'), 'QuickAsks', null)"));
  assert.equal(source.match(/quick-asks\.tsx/g)?.length, 1);
  assert.match(source, /quick && !answered && <CrashCatcher visit="" fallback=\{null\}><QuickAsks /);
});

test('quiet boundary: a part whose code cannot be fetched is left out, and the rest stays', async (t) => {
  const Gone = lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')), 'Gone', null);
  t.mock.method(console, 'error', () => {});
  const box = await draw(t, createElement('div', null, 'The answer buttons', createElement(CrashCatcher, { visit: '', fallback: null }, createElement(Gone))), () => ({}));
  await act(async () => new Promise((r) => setTimeout(r, 5)));
  assert.equal(box.textContent, 'The answer buttons');
});
