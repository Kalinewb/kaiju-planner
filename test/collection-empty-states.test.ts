// Decisions, Documentation and Technical debt: no search box on an empty page, an Add button in its place, and a way out of a search that finds nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

(FakeNode.prototype as any).contains = () => false; // the side panel checks where the cursor is
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const project = { id: 'p1', kind: 'project', title: 'Shop', data: {} };
const item = (kind: string, title: string) => ({ id: `${kind}-1`, kind, title, status: null, approved: null, data: { description: 'Something we wrote' } });

async function show(t: { after(f: () => unknown): void }, kind: 'decision' | 'doc' | 'debt', items: unknown[]) {
  const { Collection } = await import('../web/src/pages-misc.tsx' as string);
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const params = new URL(url, 'http://x').searchParams;
    return new Response(JSON.stringify(params.get('kind') === kind ? items : []));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Collection, { kind }) }))))));
  await act(async () => { for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  const nodes = (): any[] => box.all();
  return {
    inputs: () => nodes().filter((n) => n.nodeName === 'INPUT'),
    buttons: () => nodes().filter((n) => n.nodeName === 'BUTTON'),
    text: () => box.textContent as string,
  };
}

test('an empty Decisions page has no search box, says what to do and has an Add decision button that opens the new panel', async (t) => {
  const screen = await show(t, 'decision', []);
  assert.deepEqual(screen.inputs(), []);
  assert.match(screen.text(), /No decisions yet\. Write down your first one so you can find out later what was decided and why\./);
  const adds = screen.buttons().filter((b) => b.textContent === 'Add decision');
  assert.equal(adds.length, 2, 'one in the header, one in the empty state');
  await act(async () => { props(adds[1]).onClick({}); });
  assert.match(screen.text(), /New decision/);
});

test('a search that finds nothing says what was typed and Clear search empties the box and puts the cursor back in it', async (t) => {
  const screen = await show(t, 'decision', [item('decision', 'Which database')]);
  const box = () => screen.inputs()[0];
  assert.equal(box().attributes['aria-label'], 'Search decisions');
  let focused = 0;
  box().focus = () => { focused++; };
  await act(async () => { box().value = 'zebra'; props(box()).onChange({ target: box() }); });
  assert.match(screen.text(), /Nothing matches “zebra”\./);
  const clear = screen.buttons().find((b) => b.textContent === 'Clear search');
  assert.ok(clear, 'offers Clear search');
  await act(async () => { props(clear).onClick({}); });
  assert.equal(props(box()).value, '');
  assert.equal(focused, 1);
  assert.doesNotMatch(screen.text(), /Nothing matches/);
  assert.match(screen.text(), /Which database/);
});

test('the search box is named for its page', async (t) => {
  const debt = await show(t, 'debt', [item('debt', 'Old login')]);
  assert.equal(debt.inputs()[0].attributes['aria-label'], 'Search technical debt');
  assert.equal(debt.inputs()[0].attributes.placeholder, 'Search technical debt');
  const docs = await show(t, 'doc', [item('doc', 'How it is built')]);
  assert.equal(docs.inputs()[0].attributes['aria-label'], 'Search documentation');
});

test('an empty Technical debt page has its own sentence and Add button', async (t) => {
  const screen = await show(t, 'debt', []);
  assert.deepEqual(screen.inputs(), []);
  assert.match(screen.text(), /No technical debt yet\./);
  assert.ok(screen.buttons().some((b) => b.textContent === 'Add technical debt item'));
});
