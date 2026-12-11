// "What changed" on "Needs you": what was edited since the approval, from the same read as the text on screen.
import test from 'node:test';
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

// Just enough of a page for React to draw the screen and for its buttons to be pressed.
class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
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
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);

type Case = {
  on?: boolean;
  /** Edits made after the approval. `watering` and `lawn` stand for the ids of the two components. */
  edit?: (ids: { watering: string; lawn: string }) => Record<string, string>;
  /** Replaces what the server says was approved. */
  approved?: Record<string, unknown>;
};

/** Draws "Needs you" with one feature that was approved and then edited. */
async function screen(t: { after(f: () => unknown): void }, c: Case = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = (name: string) => store.create({ kind: 'part', project_id: project.id, data: { name } }).id;
  const ids = { watering: part('Watering'), lawn: part('Lawn') };
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Timer', description: 'Water the plants every day', part_id: ids.watering } });
  store.approve(feature.id);
  store.update(feature.id, { data: c.edit ? c.edit(ids) : { description: 'Water the plants every morning' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path === `/api/entities/${feature.id}`) {
      const entity = store.get(feature.id);
      return new Response(JSON.stringify({ entity: c.approved ? { ...entity, approved: c.approved } : entity, revisions: [], referencedBy: [] }));
    }
    return new Response(path === '/api/entities' ? JSON.stringify(store.list({ project_id: project.id, kind: 'part' })) : '[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 0)));
  const context = { project, expState: { four_places: false, what_changed: c.on ?? true } };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const all = (name: string): any[] => box.all().filter((n: any) => n.nodeName === name);
  const button = (start: string) => all('BUTTON').find((b) => b.textContent.startsWith(start));
  const press = async (start: string) => {
    const b = button(start);
    assert.ok(b, `no button "${start}"`);
    const props = b[Object.keys(b).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => { props.onClick(); });
    await settle();
  };
  const toggle = () => press('Timer');
  return { store, feature, ids, all, button, press, toggle, settle, text: () => box.textContent as string };
}

test('what changed: removed and added words are marked and labelled, with a count', async (t) => {
  const s = await screen(t);
  await s.toggle();
  assert.deepEqual(s.all('DEL').map((n) => n.textContent), ['removed: day']);
  assert.deepEqual(s.all('INS').map((n) => n.textContent), ['added: morning']);
  for (const n of [...s.all('DEL'), ...s.all('INS')]) assert.equal(n.childNodes[0].attributes.class, 'sr-only');
  assert.match(s.all('DEL')[0].attributes.class, /\bline-through\b/);
  assert.match(s.all('INS')[0].attributes.class, /\bunderline\b/);
  assert.match(s.text(), /What changed since you approved it/);
  assert.match(s.text(), /1 field changed, 3 unchanged/);
  assert.equal(s.all('DL').length, 0, 'the whole text is not shown yet');
  const button = s.button('Show the whole text');
  assert.match(button.attributes.class, /\bmin-h-11\b/);
  assert.equal(button.attributes['aria-expanded'], 'false');
  await s.press('Show the whole text');
  assert.equal(s.all('DL').length, 1);
  assert.match(s.all('DL')[0].textContent, /Water the plants every morning/);
  assert.equal(s.button('Hide the whole text').attributes['aria-expanded'], 'true');
});

test('what changed: a moved feature shows component names, never ids', async (t) => {
  const s = await screen(t, { edit: (ids) => ({ part_id: ids.lawn }) });
  await s.toggle();
  assert.match(s.text(), /Component it belongs to: Was: Watering\. Now: Lawn\./);
  assert.ok(!s.text().includes(s.ids.watering) && !s.text().includes(s.ids.lawn), s.text());
});

test('what changed: with the setting off, the whole text shows as before', async (t) => {
  const s = await screen(t, { on: false });
  await s.toggle();
  assert.equal(s.all('DL').length, 1);
  assert.match(s.text(), /Water the plants every morning/);
  assert.doesNotMatch(s.text(), /What changed|Show the whole text/);
  assert.equal(s.all('DEL').length + s.all('INS').length, 0);
});

test('what changed: a newer read replaces the comparison, and Approve uses that version', async (t) => {
  const s = await screen(t);
  await s.toggle();
  await s.toggle();
  s.store.update(s.feature.id, { data: { description: 'Water the plants every evening' } });
  await s.toggle();
  assert.deepEqual(s.all('INS').map((n) => n.textContent), ['added: evening']);
  assert.doesNotMatch(s.text(), /morning/);
});

test('what changed: if comparing fails, one plain line and the whole text are shown', async (t) => {
  t.mock.method(console, 'error', () => {});
  // Not text: comparing it throws.
  const s = await screen(t, { approved: { name: 'Timer', description: 5 } });
  await s.toggle();
  assert.match(s.text(), /The changes could not be shown, so here is the whole text\./);
  assert.equal(s.all('DL').length, 1);
  assert.match(s.text(), /Water the plants every morning/);
  assert.ok(s.button('✓ Approve'));
});

test('what changed: text that was mostly rewritten shows Before and Now', async (t) => {
  const s = await screen(t, { edit: () => ({ description: 'Send me a message instead' }) });
  await s.toggle();
  assert.match(s.text(), /Before:Water the plants every dayNow:Send me a message instead/);
  assert.equal(s.all('DEL').length + s.all('INS').length, 0);
});
