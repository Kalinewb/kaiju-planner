// After Log out, the browser's Back button shows only the login screen: nothing of the signed-in screens stays on the
// page, a late "please log in" does not say the login ran out, and a page the browser kept in memory starts afresh.
// The real app is drawn by React into just enough of a page and talks to a real server holding its records in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { forgetWhenLeft } from '../web/src/log-out.ts';
import { LOGIN_TITLE } from '../web/src/page-title.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what the whole app also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.querySelector = () => null;
doc.body = doc.createElement('body');
doc.documentElement = doc.createElement('html');
doc.documentElement.dataset = {};
const location = { href: '/p', reload() {} };
Object.assign(globalThis, {
  document: doc, location, IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  window: { document: doc, location, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {} },
});

const appFile: string = '../web/src/App.tsx';
const { App, RAN_OUT } = await import(appFile);

const PROJECT = 'Secret garden launch';
const RECORD = 'Pay the nursery by card';
const PASSWORD = 'correct horse battery';

test('log out: the signed-in screens are gone before the page is left, and nothing later says the login ran out', async (t) => {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword(PASSWORD);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: PROJECT } });
  store.create({ kind: 'feature', project_id: project.id, data: { name: RECORD } });

  const { createRoot } = await import('react-dom/client');
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 200)); });
  const router = createMemoryRouter([{ path: '*', element: createElement(App) }], { initialEntries: [`/p/${project.id}/features`] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle(); await settle();

  // Everything a person could read: the text, and what names or fills a control.
  const shown = () => [box.textContent, doc.title, ...box.all().flatMap((n: FakeNode) => [n.value, ...Object.values(n.attributes)])].join('\n');
  assert.ok(shown().includes(PROJECT), shown());
  assert.ok(shown().includes(RECORD), shown());

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Log out') as any;
  assert.ok(button, 'there is a Log out button');
  await act(async () => { props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
  await settle();

  const loggedOut = () => {
    const text = shown();
    for (const gone of [PROJECT, RECORD, 'Log out', RAN_OUT]) assert.equal(text.includes(gone), false, `"${gone}" is still on the page`);
    assert.ok(box.all().some((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Log in'), 'the login screen is shown');
    assert.equal(doc.title, LOGIN_TITLE);
  };
  loggedOut();
  assert.equal(location.href, '/', 'then the page is left');

  // A request from before the log out is only now refused.
  await act(async () => { await assert.rejects(api.list({})); });
  await settle();
  loggedOut();
});

function page() {
  const on: Record<string, (e: { persisted: boolean }) => void> = {};
  const state = { reloads: 0, body: { hidden: false } };
  forgetWhenLeft({ addEventListener: (type, f) => { on[type] = f; }, location: { reload: () => { state.reloads++; } }, document: { body: state.body } });
  return { state, fire: (type: 'pagehide' | 'pageshow', persisted: boolean) => on[type]({ persisted }) };
}

test('back/forward cache: a kept page is blank when it comes back, and starts afresh', () => {
  const { state, fire } = page();
  fire('pageshow', false); // the first load
  assert.deepEqual([state.reloads, state.body.hidden], [0, false]);
  fire('pagehide', true);
  assert.equal(state.body.hidden, true, 'nothing to show in the moment before the new load');
  fire('pageshow', true);
  assert.equal(state.reloads, 1);
});

test('back/forward cache: a page the browser does not keep is left alone', () => {
  const { state, fire } = page();
  fire('pagehide', false);
  assert.deepEqual([state.reloads, state.body.hidden], [0, false]);
});

test('back/forward cache: the web app sets this up when it starts', () => {
  assert.match(readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8'), /^forgetWhenLeft\(window\);/m);
});
