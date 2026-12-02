import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/toast.tsx';
const { ToastHost, toast, dismiss, aboveBar } = await import(page);

/** The message box is the `aria-live` element; the fake page keeps its inline style as properties. */
const box = (view: any) => view.all().find((n: any) => n.attributes['aria-live'] === 'polite');
const bottomOf = (view: any) => box(view).style.bottom as string | undefined;
const maxHeightOf = (view: any) => box(view).style.maxHeight as string | undefined;

/** A stand-in for the pinned bar of Needs you, with the height the browser would measure. */
const bar = (height: number) => createElement('div', { ref: (el: any) => { if (el) el.offsetHeight = height; aboveBar(el); } });
const Page = ({ withBar, height = 90 }: { withBar: boolean; height?: number }) => createElement('div', null, withBar && bar(height), createElement(ToastHost));

async function show(t: any, withBar: boolean, height?: number) {
  const view = await draw(t, createElement(Page, { withBar, height }), () => ({}));
  t.after(() => { for (let i = 1; i < 100; i++) dismiss(i); aboveBar(null); });
  await act(async () => { toast('Said no to 2 items.', { action: { label: 'Undo', run() {} } }); });
  return view;
}

test('toast above bar: without the bar the messages keep their place in the corner', async (t) => {
  const view = await show(t, false);
  assert.match(view.textContent, /Said no to 2 items\./);
  assert.equal(bottomOf(view), undefined);
  assert.match(box(view).attributes.class, /\bbottom-3\b/);
});

test('toast above bar: with the bar, the messages sit above its full height', async (t) => {
  const view = await show(t, true, 90);
  assert.match(view.textContent, /Said no to 2 items\./);
  assert.equal(bottomOf(view), 'calc(90px + 1.5rem)');
  assert.equal(maxHeightOf(view), 'calc(100dvh - 90px - 3rem)');
});

test('toast above bar: a taller bar (buttons wrapped on a phone) lifts them higher', async (t) => {
  const view = await show(t, true, 140);
  assert.equal(bottomOf(view), 'calc(140px + 1.5rem)');
});

test('toast above bar: when the bar goes away the messages return to the corner', async (t) => {
  const view = await draw(t, createElement(Page, { withBar: true }), () => ({}));
  t.after(() => { for (let i = 1; i < 100; i++) dismiss(i); aboveBar(null); });
  await act(async () => { toast('Said no to 2 items.'); });
  assert.ok(bottomOf(view));
  await act(async () => aboveBar(null)); // what React does with a ref when its bar leaves the page
  assert.ok(!bottomOf(view));
  assert.ok(!maxHeightOf(view));
});

test('toast above bar: a bar that cannot be measured still lifts the messages clear of it', async (t) => {
  const view = await draw(t, createElement('div', null, createElement('div', { ref: aboveBar }), createElement(ToastHost)), () => ({}));
  t.after(() => { for (let i = 1; i < 100; i++) dismiss(i); aboveBar(null); });
  await act(async () => { toast('Said no.'); });
  assert.equal(bottomOf(view), 'calc(128px + 1.5rem)');
});

test('toast above bar: Needs you gives its pinned bar to aboveBar, and nothing else does', () => {
  const needs = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(needs, /<div ref=\{aboveBar\} className="sticky bottom-3 /);
  const bars = [...readFileSync(new URL('../web/src/toast.tsx', import.meta.url), 'utf8').matchAll(/bottom-3/g)];
  assert.equal(bars.length, 1, 'the corner position is still written once');
});
