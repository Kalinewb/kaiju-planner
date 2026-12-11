// The bar under the drafts on "Needs you" is pinned only while a draft is ticked, so it does not cover a phone screen.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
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
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);

/** Draws "Needs you" with one draft component, "Shed". */
async function screen(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => new Response(url.split('?')[0].endsWith('/attention') ? JSON.stringify(store.attention(project.id)) : '[]')) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await act(async () => new Promise<void>((done) => { setImmediate(done); }));

  const all = (): any[] => box.all();
  /** The bar is the box around the "Approve selected" button and the button's row. */
  const bar = () => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Approve selected').parentNode.parentNode;
  const tick = async () => {
    const input = all().find((n) => n.nodeName === 'INPUT' && n.attributes['aria-label'] === 'Select Shed');
    await act(async () => { input[Object.keys(input).find((k) => k.startsWith('__reactProps'))!].onChange(); });
  };
  const classes = () => (bar().attributes.class as string).split(' ');
  return { bar, classes, tick };
}

test('needs bar: with nothing ticked it is not pinned, has no shadow and says what to do', async (t) => {
  const s = await screen(t);
  assert.ok(!s.classes().includes('sticky'));
  assert.ok(!s.classes().includes('shadow-lg'));
  assert.match(s.bar().textContent, /Tick drafts to approve or say no to several at once\./);
});

test('needs bar: ticking a draft pins it and counts the ticks, and unticking lets it go again', async (t) => {
  const s = await screen(t);
  await s.tick();
  assert.ok(s.classes().includes('sticky'));
  assert.match(s.bar().textContent, /1 selected\./);
  await s.tick();
  assert.ok(!s.classes().includes('sticky'));
});
