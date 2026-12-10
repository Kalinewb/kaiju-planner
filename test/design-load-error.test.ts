// The designer checks its pages again by itself. While the first load has failed, those checks must not
// swap the error and Try again for "Loading…" and back.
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
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');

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

const OFFLINE = /Can't reach your planner/;

/** A real, logged-in server with a page, drawn in the designer while the list of pages cannot be read. */
async function designer(t: T) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  /** How reading the pages goes: it fails, it gets no answer until `answer` is called, or it works. */
  const net = { pages: 'fail' as 'fail' | 'hold' | 'ok', held: [] as (() => void)[], reads: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('kind=page')) {
      net.reads++;
      if (net.pages === 'hold') await new Promise<void>((r) => net.held.push(r));
      if (net.pages === 'fail') throw new TypeError('offline');
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(async () => { pageSaves.forgetAnswers(); globalThis.fetch = realFetch; });
  const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  await api.create({ kind: 'page', project_id: project.id, data: { name: 'One', part_id: part.id, elements: '[]' } });

  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: part.id, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(() => act(async () => root.unmount()));
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  await find(button('Try again'));
  return {
    net, find, button,
    press: async (label: string) => { const n = await find(button(label)); await act(async () => props(n).onClick()); },
    text: () => box.textContent as string,
    failed: () => {
      assert.match(box.textContent, OFFLINE);
      assert.ok(box.all().some(button('Try again')), 'Try again is offered');
      assert.doesNotMatch(box.textContent, /Loading…/);
    },
    answer: async (as: 'fail' | 'ok') => { net.pages = as; await act(async () => { for (const r of net.held.splice(0)) r(); }); await wait(100); },
  };
}

test('a failed first load keeps its error and Try again while background checks run', async (t) => {
  const ui = await designer(t);
  ui.failed();
  const before = ui.net.reads;
  ui.net.pages = 'hold';
  await comeBack();
  assert.equal(ui.net.reads, before + 1, 'the pages are checked again');
  ui.failed();
  await ui.answer('fail');
  ui.failed();
});

test('a background check that succeeds shows the pages', async (t) => {
  const ui = await designer(t);
  ui.net.pages = 'ok';
  await comeBack();
  await ui.find(ui.button('One'));
  assert.doesNotMatch(ui.text(), OFFLINE);
});

test('Try again still shows that it is loading', async (t) => {
  const ui = await designer(t);
  ui.net.pages = 'hold';
  await ui.press('Try again');
  assert.match(ui.text(), /Loading…/);
  await ui.answer('ok');
  await ui.find(ui.button('One'));
});
