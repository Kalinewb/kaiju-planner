// A long check is read in full: its text wraps in a box that grows with it, and the buttons move below it.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from 'tailwindcss';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into.
class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get parentElement() { return this.parentNode; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {}
  focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);

const NAMES = ['Not tested', 'Pass', 'Fail', 'Skip'];
const STATES = ['todo', 'pass', 'fail', 'skip'];

const LONG = 'Open the app on a phone, add a plant with a very long name, close the app, open it again and make sure the name, the watering day and the photo are all still there. https://example.com/' + 'a'.repeat(120);

/** Draws the QA page with one failed check holding a long text. */
async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const qa = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Release check', items: JSON.stringify([{ id: 'a', text: LONG, state: 'fail', note: '' }]) } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (init.method && init.method !== 'GET') return reply(store.update(qa.id, JSON.parse(String(init.body))));
    return reply(store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1]))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the autosave waits on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) }))))));
  await settle();
  const props = (n: any): any => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (test: (n: any) => boolean): any => { const n = box.all().find((x: any) => x.nodeType === 1 && test(x)); assert.ok(n); return n; };
  const labelled = (label: string) => find((n) => props(n)['aria-label'] === label || n.attributes['aria-label'] === label);
  return { box, props, find, labelled, settle, saved: () => (JSON.parse(store.get(qa.id).data.items) as { text: string }[]).map((i) => i.text) };
}

const classes = (view: { props: (n: any) => any }, n: any): string[] => String(view.props(n).className).split(' ');

/** The CSS Tailwind writes for these classes. */
async function css(names: string[]): Promise<string> {
  const compiler = await compile('@theme { --spacing: 0.25rem; } @tailwind utilities;');
  return compiler.build(names).replace(/\s+/g, ' ');
}

test('QA check text: a long check is shown in full', async (t) => {
  const view = await show(t);
  const text = view.labelled('Check');
  assert.equal(text.nodeName, 'TEXTAREA', 'a one-line input cannot wrap');
  assert.equal(view.props(text).value, LONG);

  // The hidden copy that gives the box its height: the same text, wrapped, long words broken, in the same grid cell.
  const [copy] = text.parentNode.children;
  assert.equal(copy.textContent, LONG);
  assert.equal(copy.attributes['aria-hidden'], 'true');
  for (const name of ['invisible', 'whitespace-pre-wrap', 'break-words', 'col-start-1', 'row-start-1']) assert.ok(classes(view, copy).includes(name), name);
  for (const name of ['col-start-1', 'row-start-1', 'self-stretch', '!resize-none']) assert.ok(classes(view, text).includes(name), name);
  const all = [...classes(view, text), ...classes(view, copy), ...classes(view, text.parentNode)];
  assert.ok(!all.some((c) => /truncate|nowrap|line-clamp|ellipsis|^!?(max-)?h-\d/.test(c)), all.join(' '));

  // The buttons come after the text in a row that wraps, so they can move below it.
  const row = text.parentNode.parentNode;
  assert.ok(classes(view, row).includes('flex') && classes(view, row).includes('flex-wrap'));
  assert.equal(row.children[0], text.parentNode);
  assert.ok(row.children[1].all().some((n: any) => n.attributes.role === 'radiogroup'));
  assert.match(await css(classes(view, text.parentNode)), /flex-basis: calc\(var\(--spacing\) \* 72\)/);
});

test('QA check text: Enter and pasted line breaks do not split a check', async (t) => {
  const view = await show(t);
  const text = view.labelled('Check');
  let stopped = false;
  await act(async () => view.props(text).onKeyDown({ key: 'Enter', preventDefault: () => { stopped = true; } }));
  assert.ok(stopped);
  await act(async () => view.props(text).onChange({ target: { value: 'Opens\r\nand\nsaves' } }));
  await view.settle();
  assert.deepEqual(view.saved(), ['Opens and saves']);
});

test('QA check text: the add box has a short hint, with the rest written below it', async (t) => {
  const view = await show(t);
  const add = view.labelled('Add a check');
  assert.equal(view.props(add).placeholder, 'Add a check…');
  const hint = view.find((n) => n.nodeName === 'P' && n.textContent === 'Press Enter to add. Paste several lines to add several checks.');
  assert.equal(view.props(add)['aria-describedby'], view.props(hint).id);
});
