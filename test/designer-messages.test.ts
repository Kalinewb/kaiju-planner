// The UI builder shows its success and failure messages with the app's shared message component.
// Run with: node --test test/designer-messages.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { TestContext } from 'node:test';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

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

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const OFFLINE = 'Could not add the page. Check your connection and try again.';

/** The designer of a component with one page, and the app's message corner, which can be left while the corner stays. */
async function designer(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (net.down && init.method === 'POST') throw new TypeError('offline');
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  await api.create({ kind: 'page', project_id: project.id, data: { name: 'Main', part_id: part.id, elements: '[]' } });

  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: part.id, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame = createElement(ScopeContext.Provider, { value: scope }, createElement(Fragment, null, createElement(Outlet, { context: { project } }), createElement(ToastHost)));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }, { path: '/away', element: createElement('p', null, 'Away') }] }], { initialEntries: ['/design'] });
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: FakeNode) => boolean): Promise<FakeNode> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const press = async (what: (n: FakeNode) => boolean) => { const n = await find(what); await act(async () => props(n).onClick({ preventDefault() {}, stopPropagation() {} })); };
  const button = (label: string) => (n: FakeNode) => n.nodeName === 'BUTTON' && n.textContent === label;
  await find(button('Page ▾'));
  return {
    net, find,
    press: (label: string) => press(button(label)),
    dismiss: () => press((n) => n.attributes['aria-label'] === 'Dismiss'),
    leave: () => act(async () => { await router.navigate('/away'); }),
    messages: (role: 'alert' | 'status') => box.all().filter((n) => n.attributes.role === role && n.attributes.class?.includes('enter-toast')),
    alerts: () => box.all().filter((n) => n.attributes.role === 'alert'),
  };
}

const text = (message: FakeNode) => message.all().find((n) => n.nodeName === 'SPAN')!.textContent;

test('a success message is the shared one, announced as a status', async (t) => {
  const ui = await designer(t);
  await ui.press('Page ▾');
  await ui.press('Duplicate page');
  await ui.find((n) => n.textContent === 'Page duplicated.');
  assert.deepEqual(ui.messages('status').map(text), ['Page duplicated.']);
  await ui.dismiss();
  assert.deepEqual(ui.messages('status'), []);
});

test('a failure is shown once, as an alert with a 44 px dismiss button, and a new one replaces it', async (t) => {
  const ui = await designer(t);
  ui.net.down = true;
  await ui.press('+ Page');
  await ui.find((n) => n.attributes.role === 'alert');
  assert.equal(ui.alerts().length, 1);
  assert.deepEqual(ui.messages('alert').map(text), [OFFLINE]);
  const close = ui.alerts()[0].all().find((n) => n.nodeName === 'BUTTON')!;
  assert.equal(close.attributes['aria-label'], 'Dismiss');
  assert.match(close.attributes.class, /(^| )h-11 w-11 /);
  await ui.press('+ Page');
  await ui.find((n) => n.attributes.role === 'alert');
  assert.equal(ui.alerts().length, 1);
  await ui.dismiss();
  assert.deepEqual(ui.alerts(), []);
});

test('leaving the designer takes its failure message with it', async (t) => {
  const ui = await designer(t);
  ui.net.down = true;
  await ui.press('+ Page');
  await ui.find((n) => n.attributes.role === 'alert');
  await ui.leave();
  assert.deepEqual(ui.alerts(), []);
});
