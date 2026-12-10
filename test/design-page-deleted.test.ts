// A design page that is open while it is deleted somewhere else (Claude Code, or another tab) must not just
// vanish: the designer names it and says it can be restored from the Trash.
// The designer is drawn by React into just enough of a page to use it, and it talks to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { newEl, parseElements } from '../shared/uikit.ts';
import type { Entity } from '../shared/schema.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { createPageSaves, pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');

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
  contains(n: Node_) { return n === this || this.all().includes(n); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
/** What the app listens for on the window and the document, so a test can say "you came back to this tab". */
const listeners = new Map<string, Set<() => void>>();
const events = {
  addEventListener: (name: string, f: () => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(f); },
  removeEventListener: (name: string, f: () => void) => { listeners.get(name)?.delete(f); },
};
const doc: any = Object.assign(new Node_(9, '#document', null), { visibilityState: 'visible' });
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
const win = { document: doc, HTMLIFrameElement: class {}, ...events };
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });
// React listens on the elements it draws into; only the app's own listeners are collected.
Object.assign(doc, events);

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const comeBack = async () => { await act(async () => { for (const name of ['focus', 'visibilitychange']) for (const f of [...listeners.get(name) ?? []]) f(); }); await wait(100); };
const elements = (...types: string[]) => JSON.stringify(types.map((type) => newEl(type)));

/** A real, logged-in server with a component that has the pages "One" and "Two". `net.down` loses every save. */
async function server(t: T) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (net.down && init?.method && init.method !== 'GET') throw new TypeError('offline');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(async () => { net.down = false; pageSaves.forgetAnswers(); globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  const add = (name: string) => api.create({ kind: 'page', project_id: project.id, data: { name, part_id: part.id, elements: '[]' } });
  const one = await add('One'), two = await add('Two');
  const stored = (p: Entity) => store.get(p.id).data;
  const types = (p: Entity) => parseElements(stored(p).elements).map((e) => e.type);
  /** The same page changed somewhere else, which this tab is not told about. */
  const elsewhere = (p: Entity, data: Record<string, string>) => store.update(p.id, { data, actor: 'Claude Code' });
  const pages = () => store.list({ project_id: project.id, kind: 'page' });
  const until = async (read: () => unknown, expected: unknown) => {
    for (let i = 0; i < 200; i++) { if (JSON.stringify(read()) === JSON.stringify(expected)) return; await wait(); }
    assert.deepEqual(read(), expected);
  };
  return { app, store, net, project, part, one, two, stored, types, elsewhere, pages, until };
}

/** Draws the designer and lets you use it. */
async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(() => act(async () => { for (const n of box.all().filter((x: any) => x.attributes['aria-label'] === 'Dismiss')) props(n).onClick(); root.unmount(); }));
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const press = async (what: (n: any) => boolean) => { const n = await find(what); await act(async () => props(n).onClick(event)); };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  const byId = (id: string) => (n: any) => n.attributes.id === id;
  await find(button('One'));
  return {
    find, text: () => box.textContent as string, press: (label: string) => press(button(label)),
    show: (title: string) => press((n) => n.attributes.role === 'tab' && n.textContent === title),
    addElement: async (label: string) => { await press(button('+ Add element')); await press((n) => n.attributes.role === 'option' && n.textContent.startsWith(label)); },
    sizeMenu: () => press((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Size:')),
    confirmDelete: async () => {
      const dialog = await find((n) => n.attributes.role === 'dialog' || n.attributes.role === 'alertdialog');
      const n = dialog.all().find(button('Delete page'));
      await act(async () => props(n).onClick(event));
    },
    type: async (id: string, value: string) => { const n = await find(byId(id)); await act(async () => props(n).onChange({ target: { value } })); },
    /** Types a new name in the "Page" menu and leaves the field; `meanwhile` happens while typing. */
    rename: async (name: string, meanwhile?: () => unknown) => {
      await press(button('Page ▾'));
      await act(async () => props(await find(byId('page-name'))).onFocus({ currentTarget: {} }));
      await meanwhile?.();
      const n = await find(byId('page-name'));
      await act(async () => props(n).onBlur({ target: { value: name } }));
    },
    value: async (id: string) => props(await find(byId(id))).value as string,
    outline: (count: number) => find((n) => n.nodeName === 'DIV' && n.textContent.startsWith(`Outline (${count})`)),
    alert: () => box.all().find((n: any) => n.attributes.role === 'alert')?.textContent as string | undefined,
  };
}

const message = /The page “One” was deleted somewhere else \(another tab, or Claude Code\)\. You can restore it from the Trash\./;
const tab = (title: string) => (n: any) => n.attributes.role === 'tab' && n.textContent === title && n.attributes['aria-selected'] === 'true';
const count = (text: string, part: RegExp) => text.match(new RegExp(part, 'g'))?.length ?? 0;

test('the open page deleted elsewhere is named, with the Trash, and another page is shown', async (t) => {
  const { store, project, part, one } = await server(t);
  const ui = await designer(t, project, part.id);
  store.remove(one.id, true);
  await comeBack();
  await ui.find(tab('Two'));
  assert.match(ui.text(), message);
  await comeBack();
  assert.equal(count(ui.text(), message), 1);
});

test('the only page deleted elsewhere is named above the empty designer', async (t) => {
  const { store, project, part, one, two } = await server(t);
  store.remove(two.id, true);
  const ui = await designer(t, project, part.id);
  store.remove(one.id, true);
  await comeBack();
  await ui.find((n) => n.textContent === 'Add the first page');
  assert.match(ui.text(), message);
});

test('a page that was saved here and then deleted elsewhere is named too', async (t) => {
  const { store, project, part, one, types, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  await until(() => types(one), ['divider']);
  store.remove(one.id, true);
  await comeBack();
  await ui.find(tab('Two'));
  assert.match(ui.text(), message);
});

test('deleting a page that is not open says nothing', async (t) => {
  const { store, project, part, two } = await server(t);
  const ui = await designer(t, project, part.id);
  store.remove(two.id, true);
  await comeBack();
  assert.doesNotMatch(ui.text(), /deleted somewhere else/);
});

test('deleting the page here says nothing about somewhere else', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.press('Page ▾');
  await ui.press('Delete page');
  await ui.confirmDelete();
  await ui.find(tab('Two'));
  await comeBack();
  assert.match(ui.text(), /Deleted "One"/);
  assert.doesNotMatch(ui.text(), /deleted somewhere else/);
});

test('with an unsaved change only the notice with “Save mine as a copy” is shown', async (t) => {
  const { store, project, part, one, pages, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  store.remove(one.id, true);
  await comeBack();
  assert.match(ui.alert()!, /The page “One” was deleted somewhere else while you had it open/);
  assert.doesNotMatch(ui.text(), message);
  await ui.press('Save mine as a copy');
  await until(() => pages().map((p) => p.data.name), ['Two', 'One (my version)']);
  await comeBack();
  assert.doesNotMatch(ui.text(), message);
});

test('a save that finds its page deleted does not add the message once the list catches up', async (t) => {
  const { store, project, part, one } = await server(t);
  const ui = await designer(t, project, part.id);
  store.remove(one.id, true);
  await ui.addElement('Separator line');
  await ui.find((n) => n.textContent === 'Save mine as a copy');
  await comeBack();
  assert.doesNotMatch(ui.text(), message);
});
