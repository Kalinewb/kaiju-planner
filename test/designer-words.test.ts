// The UI builder speaks plainly: its example is neutral, it explains the UI kit without assuming omarchy-ui,
// and a failed action says what happened and what to do next, with a Dismiss button of at least 44 px.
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
import { Auth, LoginLimiter } from '../server/auth.ts';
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
const { ToastHost } = await load('../web/src/toast.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { couldNot } = await load('../web/src/could-not.ts') as typeof import('../web/src/could-not.ts');
const { ApiError } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');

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
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** A real, logged-in server with a component that has no pages yet. `net.down` loses every request that changes something. */
async function server(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (net.down && init?.method === 'POST') throw new TypeError('offline');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  return { net, project, part };
}

async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  return {
    find, button, text: () => box.textContent as string,
    press: async (label: string) => { const n = await find(button(label)); await act(async () => props(n).onClick(event)); },
    alert: () => box.all().find((n: any) => n.attributes.role === 'alert'),
  };
}

const designerSource = readFileSync(new URL('../web/src/designer.tsx', import.meta.url), 'utf8');

test('the sample-values example is neutral, and no real person is named', () => {
  assert.match(designerSource, /e\.g\. count=3, name=Sam/);
  assert.doesNotMatch(designerSource, /graveklar/i);
});

test('the UI kit is explained in plain words on the empty designer', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.find(ui.button('Add the first page'));
  assert.match(ui.text(), /ready-made pieces such as buttons, switches and lists \(together they are called the UI kit\)/);
  assert.doesNotMatch(ui.text(), /omarchy/i);
});

test('"Add the first page" that fails says what happened and what to do, with a 44 px dismiss button', async (t) => {
  const { net, project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  net.down = true;
  await ui.press('Add the first page');
  const alert = await ui.find((n) => n.attributes.role === 'alert');
  assert.equal(alert.textContent, `Could not add the page. Check your connection and try again.×`);
  const dismiss = alert.all().find((n: any) => n.nodeName === 'BUTTON');
  assert.match(dismiss.attributes.class ?? dismiss.attributes.className ?? '', /\bh-11\b/);
  net.down = false;
  await ui.press('×');
  assert.equal(ui.alert(), undefined);
  await ui.press('Add the first page');
  await ui.find((n) => n.textContent.startsWith('Outline (0)'));
});

test('couldNot says what failed, why when the planner said, and what to do next', () => {
  assert.equal(couldNot('Could not move the page.', new ApiError(0, { error: "Can't reach your planner right now. Check your connection, then try again." })), 'Could not move the page. Check your connection and try again.');
  assert.equal(couldNot('Could not move the page.', new ApiError(400, { error: 'That page is not in this component' })), 'Could not move the page. That page is not in this component.');
  assert.match(couldNot('Could not delete the page.', new ApiError(404, { error: 'Not found' })), /not there any more.*Trash/);
  assert.equal(couldNot('Could not add the page.', new Error('boom')), 'Could not add the page. Check your connection and try again.');
  assert.doesNotMatch(couldNot('Could not add the page.', new Error('TypeError: x is undefined')), /TypeError|undefined/);
});
