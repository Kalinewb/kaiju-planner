// A page that loads its code on first use shows "Loading…" meanwhile, and when its code cannot be fetched
// (offline, or an old file removed by a new deploy) the friendly crash screen with its Reload button, never a raw error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Fragment, act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page to draw into (as in unsaved-forms.test.ts).
class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  contains(n: unknown) { return n === this || this.all().includes(n as Node_); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
page.addEventListener = page.removeEventListener = () => {};
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const { createRoot } = await import('react-dom/client');
const lazyPath: string = '../web/src/lazy-page.tsx';
const errorPath: string = '../web/src/error-screen.tsx';
const { lazyPage } = await import(lazyPath);
const { CrashCatcher } = await import(errorPath);

/** Draws the element and lets pending loads settle. */
async function show(element: unknown) {
  const box = page.createElement('div'); const root = createRoot(box);
  await act(async () => root.render(element as any));
  const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
  return { text: () => box.textContent as string, settle, stop: () => act(async () => root.unmount()) };
}

test('lazy page: shows the usual Loading… while its code loads, then the page', async () => {
  let arrive: (m: { Hello: () => unknown }) => void = () => {};
  const Hello = lazyPage(() => new Promise<{ Hello: () => unknown }>((r) => { arrive = r; }), 'Hello');
  const view = await show(createElement(Hello));
  assert.match(view.text(), /Loading…/);
  arrive({ Hello: () => createElement(Fragment, null, 'Hello page') });
  await view.settle();
  assert.equal(view.text(), 'Hello page');
  await view.stop();
});

test('lazy page: passes its props on to the page', async () => {
  const Echo = lazyPage(async () => ({ Echo: ({ word }: { word: string }) => createElement(Fragment, null, `word: ${word}`) }), 'Echo');
  const view = await show(createElement(Echo, { word: 'plain' }));
  await view.settle();
  assert.equal(view.text(), 'word: plain');
  await view.stop();
});

test('lazy page: code that cannot be fetched shows the crash screen with Reload, not the error', async () => {
  const Gone = lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/qa-OLD123.js')), 'Gone');
  const logged = console.error; console.error = () => {}; // React reports the error it caught; the test reads the screen instead
  try {
    const view = await show(createElement(MemoryRouter, null, createElement(CrashCatcher, { visit: 'a' }, createElement(Gone))));
    await view.settle();
    const text = view.text();
    assert.match(text, /This page stopped working/);
    assert.match(text, /Reload page/);
    assert.doesNotMatch(text, /Failed to fetch|qa-OLD123|TypeError|Loading…/);
    await view.stop();
  } finally { console.error = logged; }
});

test('lazy page: the sidebar tree stays quiet while it loads', async () => {
  const Quiet = lazyPage(() => new Promise<{ Quiet: () => unknown }>(() => {}), 'Quiet', null);
  const view = await show(createElement(Quiet));
  assert.equal(view.text(), '');
  await view.stop();
});
