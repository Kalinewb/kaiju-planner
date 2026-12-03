// The result buttons of a check are one choice from the keyboard: one Tab stop, and the arrow keys move and save.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

// Just enough of a page for React to draw a screen into, noting which element was given the keyboard.
let focused: Node_ | null = null;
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
  focus() { focused = this; }
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);

const NAMES = ['Not tested', 'Pass', 'Fail', 'Skip'];
const STATES = ['todo', 'pass', 'fail', 'skip'];

/** Draws the QA page with two checks: the first at the given result, the second failed. */
async function show(t: TestContext, first: string) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const items = [{ id: 'a', text: 'Opens', state: first, note: '' }, { id: 'b', text: 'Saves', state: 'fail', note: '' }];
  const qa = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Release check', items: JSON.stringify(items) } });
  const net = { sent: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (init.method && init.method !== 'GET') {
      assert.equal(`${init.method} ${path}`, `PATCH /api/entities/${qa.id}`);
      net.sent++;
      return reply(store.update(qa.id, JSON.parse(String(init.body))));
    }
    return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the autosave waits on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  focused = null;
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const groups = (): any[] => box.all().filter((n: Node_) => n.attributes.role === 'radiogroup');
  const buttons = (check: number): any[] => groups()[check].children;
  return {
    net, settle, buttons,
    saved: () => (JSON.parse(store.get(qa.id).data.items) as { state: string }[]).map((i) => i.state),
    ticked: (check: number) => buttons(check).filter((b) => b.attributes['aria-checked'] === 'true').map((b) => b.attributes['aria-label']),
    stops: (check: number) => buttons(check).filter((b) => props(b).tabIndex === 0).map((b) => b.attributes['aria-label']),
    others: (check: number) => buttons(check).map((b) => props(b).tabIndex).filter((i) => i !== 0),
    /** Presses a key on one result button; says whether the browser's own action (scrolling) was stopped. */
    async key(check: number, result: string, key: string, held: Record<string, boolean> = {}) {
      const b = buttons(check)[NAMES.indexOf(result)];
      let prevented = false;
      await act(async () => { props(b).onKeyDown?.({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held, currentTarget: b, preventDefault: () => { prevented = true; } }); });
      return prevented;
    },
    async click(check: number, result: string) { await act(async () => { props(buttons(check)[NAMES.indexOf(result)]).onClick({}); }); },
  };
}

test('QA result keys: each group has one Tab stop, on the ticked result, which follows a click', async (t) => {
  const view = await show(t, 'pass');
  assert.deepEqual([view.stops(0), view.stops(1)], [['Pass'], ['Fail']]);
  assert.deepEqual(view.others(0), [-1, -1, -1]);
  assert.deepEqual(view.others(1), [-1, -1, -1]);
  await view.click(0, 'Skip');
  assert.deepEqual([view.stops(0), view.ticked(0), view.stops(1)], [['Skip'], ['Skip'], ['Fail']]);
});

for (const { key, from, to } of [
  { key: 'ArrowRight', from: 'Pass', to: 'Fail' },
  { key: 'ArrowDown', from: 'Pass', to: 'Fail' },
  { key: 'ArrowLeft', from: 'Fail', to: 'Pass' },
  { key: 'ArrowUp', from: 'Fail', to: 'Pass' },
  { key: 'ArrowRight', from: 'Skip', to: 'Not tested' },
  { key: 'ArrowDown', from: 'Skip', to: 'Not tested' },
  { key: 'ArrowLeft', from: 'Not tested', to: 'Skip' },
  { key: 'ArrowUp', from: 'Not tested', to: 'Skip' },
]) {
  test(`QA result keys: ${key} on ${from} ticks, focuses and saves ${to}`, async (t) => {
    const view = await show(t, STATES[NAMES.indexOf(from)]);
    assert.equal(await view.key(0, from, key), true, 'the page does not scroll');
    assert.deepEqual([view.ticked(0), view.stops(0)], [[to], [to]]);
    assert.equal(focused, view.buttons(0)[NAMES.indexOf(to)]);
    await view.settle();
    assert.equal(view.net.sent, 1);
    assert.deepEqual(view.saved(), [STATES[NAMES.indexOf(to)], 'fail']);
    assert.deepEqual([view.ticked(1), view.stops(1)], [['Fail'], ['Fail']], 'the other check is left alone');
  });
}

test('QA result keys: other keys, and arrows with Alt, Ctrl, Cmd or Shift, change nothing', async (t) => {
  const view = await show(t, 'pass');
  for (const key of ['Tab', 'Enter', ' ', 'Escape', 'Home', 'End', 'PageDown', 'a']) assert.equal(await view.key(0, 'Pass', key), false, key);
  for (const held of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) assert.equal(await view.key(0, 'Pass', 'ArrowLeft', { [held]: true }), false, held);
  await view.settle();
  assert.deepEqual([view.ticked(0), view.ticked(1), view.saved()], [['Pass'], ['Fail'], ['pass', 'fail']]);
  assert.equal(focused, null);
  assert.equal(view.net.sent, 0);
});
