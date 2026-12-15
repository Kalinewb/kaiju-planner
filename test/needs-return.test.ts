// Coming back to Needs you (window focus, tab visible) reads it again; hidden tabs and left pages read nothing.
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
// Listeners that can be fired, unlike the stand-ins in test/needs-fresh-details.test.ts.
const listeners = new Map<string, Set<() => void>>();
const hook = (target: any, prefix: string) => {
  target.addEventListener = (type: string, f: () => void) => { const k = prefix + type; listeners.set(k, (listeners.get(k) ?? new Set()).add(f)); };
  target.removeEventListener = (type: string, f: () => void) => { listeners.get(prefix + type)?.delete(f); };
};
const win: any = { document: page, HTMLIFrameElement: class {} };
hook(win, 'window:'); hook(page, 'document:');
page.visibilityState = 'visible';
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);



async function screen(t: { after(f: () => unknown): void }) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const draft = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name, description: `First text of ${name}` } });
  const a = draft('Draft A');
  const server = { asked: 0, attention: 0, offline: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    server.asked++;
    if (server.offline) throw new TypeError('fetch failed');
    if (path.endsWith('/attention')) { server.attention++; return new Response(JSON.stringify(store.attention(project.id))); }
    if (path.startsWith('/api/entities/')) return new Response(JSON.stringify({ entity: store.get(path.split('/').pop()!), revisions: [], referencedBy: [] }));
    return new Response('[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  let mounted = true;
  const unmount = async () => { if (mounted) { mounted = false; await act(async () => root.unmount()); } };
  t.after(async () => { await unmount(); globalThis.fetch = realFetch; page.visibilityState = 'visible'; });
  const settle = (ms = 0) => act(async () => new Promise((done) => setTimeout(done, ms)));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const all = (): any[] => box.all();
  const propsOf = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const fire = async (key: string) => { for (const f of [...(listeners.get(key) ?? [])]) await act(async () => { f(); }); await settle(150); };
  return {
    store, project, a, server, settle, unmount, fire, all, propsOf,
    text: () => box.textContent as string,
    draft,
    button: (label: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(label)),
    tick: (name: string) => all().find((n) => n.attributes['aria-label'] === `Select ${name}`),
  };
}

test('needs return: a draft added on the server appears when the window gets focus', async (t) => {
  const s = await screen(t);
  assert.ok(!s.text().includes('Draft Z'));
  s.draft('Draft Z');
  await s.fire('window:focus');
  assert.ok(s.text().includes('Draft Z'), s.text());
  assert.ok(!s.text().includes('Loading…'));
});

test('needs return: becoming visible reads again, and focus plus visible together read once', async (t) => {
  const s = await screen(t);
  s.draft('Draft Y');
  const before = s.server.attention;
  await act(async () => { for (const k of ['window:focus', 'document:visibilitychange']) for (const f of listeners.get(k) ?? []) f(); });
  await s.settle(150);
  assert.ok(s.text().includes('Draft Y'));
  assert.equal(s.server.attention - before, 1, 'focus plus visible must make one read');
});

test('needs return: an open draft shows its new text after return', async (t) => {
  const s = await screen(t);
  await act(async () => { s.propsOf(s.button('Draft A')).onClick(); });
  await s.settle();
  assert.match(s.text(), /First text of Draft A/);
  s.store.update(s.a.id, { data: { description: 'Changed by Claude' } });
  await s.fire('document:visibilitychange');
  assert.match(s.text(), /Changed by Claude/);
  assert.doesNotMatch(s.text(), /Description: First text of Draft A/);
});

test('needs return: nothing is requested while hidden or after the page is left', async (t) => {
  const s = await screen(t);
  page.visibilityState = 'hidden';
  const before = s.server.asked;
  await s.fire('window:focus'); await s.fire('document:visibilitychange');
  assert.equal(s.server.asked, before);
  page.visibilityState = 'visible';
  await s.unmount();
  assert.equal(listeners.get('window:focus')?.size ?? 0, 0, 'focus listener is still attached');
  assert.equal(listeners.get('document:visibilitychange')?.size ?? 0, 0, 'visibility listener is still attached');
  const after = s.server.asked;
  await s.fire('window:focus');
  assert.equal(s.server.asked, after);
});

test('needs return: a failed refresh keeps the rows and says so', async (t) => {
  const s = await screen(t);
  s.server.offline = true;
  await s.fire('window:focus');
  assert.ok(s.text().includes('Draft A'));
  assert.ok(s.text().includes('Could not refresh this list'));
  assert.ok(!s.text().includes('Loading…'));
});

test('needs return: a ticked draft that changed while away is unticked, with a plain sentence', async (t) => {
  const s = await screen(t);
  await act(async () => { s.propsOf(s.tick('Draft A')).onChange(); });
  assert.equal(s.tick('Draft A').checked ?? s.propsOf(s.tick('Draft A')).checked, true);
  s.store.update(s.a.id, { data: { description: 'Sneaky new text' } });
  await s.fire('window:focus');
  assert.equal(s.propsOf(s.tick('Draft A')).checked, false);
  assert.match(s.text(), /Changed while you were away, so no longer ticked: Draft A/);
  assert.ok(s.button('Approve selected').disabled || s.propsOf(s.button('Approve selected')).disabled);
});

test('needs return: a ticked draft that did not change stays ticked', async (t) => {
  const s = await screen(t);
  await act(async () => { s.propsOf(s.tick('Draft A')).onChange(); });
  await s.fire('window:focus');
  assert.equal(s.propsOf(s.tick('Draft A')).checked, true);
  assert.doesNotMatch(s.text(), /no longer ticked/);
});
