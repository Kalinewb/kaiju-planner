// A move that fails says so, in plain words, on the Roadmap (a phase) and on the Design tab (a page). The list is
// then read again, and nothing is left as an unhandled rejection. Both screens talk to a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// What these screens need of a page beyond the shared fake one.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Roadmap } = await load('../web/src/planning.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

const unhandled: unknown[] = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

/** What happens to the next move: it works, or it fails in one of these ways. */
type Fault = 'none' | 'not sent' | 'answer lost' | 'server error' | 'deleted elsewhere';

/** A real, logged-in server holding a component with two phases or two pages, and the screen that lists them. */
async function show(t: TestContext, kind: 'phase' | 'page') {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const make = (name: string) => store.create({ kind, project_id: project.id, data: { name, part_id: part.id, ...(kind === 'page' ? { elements: '[]' } : {}) } });
  make('One'); const two = make('Two');
  const net = { fault: 'none' as Fault, asked: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    net.asked.push(`${method} ${url}`);
    const send = () => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
    if (url !== '/api/reorder') return send();
    if (net.fault === 'not sent') throw new TypeError('offline');
    if (net.fault === 'answer lost') { await send(); throw new TypeError('connection dropped'); }
    if (net.fault === 'server error') return new Response(JSON.stringify({ error: 'Something went wrong on the server.' }), { status: 500 });
    if (net.fault === 'deleted elsewhere') store.remove(two.id, false);
    return send();
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: part.id, includeInside: false, ids: new Set([part.id]), base: '', projectBase: '' };
  const frame = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: createElement(Fragment, null, createElement(kind === 'phase' ? Roadmap : DesignPage), createElement(ToastHost)) }] }]);
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: FakeNode) => boolean) => { const n = box.all().find(what); assert.ok(n, `not on screen: ${box.textContent}`); return n; };
  /** Presses without waiting for what the button starts, as a browser does: a failure nobody catches stays uncaught. */
  const press = async (what: (n: FakeNode) => boolean) => {
    const n = find(what);
    await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });
    await settle();
  };
  const button = (label: string) => (n: FakeNode) => n.nodeName === 'BUTTON' && n.textContent === label;
  return {
    net, settle,
    /** The names in the order the screen lists them. */
    shown: () => kind === 'phase'
      ? box.all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent.replace(/^\d+\. /, ''))
      : find((n) => n.attributes['aria-label'] === 'Pages').all().filter((n) => n.attributes.role === 'tab').map((n) => n.textContent),
    /** Moves "Two" in front of "One". */
    async move() {
      if (kind === 'phase') return press((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === 'Move Two up' && !props(n).disabled);
      await press((n) => n.attributes.role === 'tab' && n.textContent === 'Two');
      await press(button('Page ▾'));
      await press(button('← Move left'));
    },
    alert: () => box.all().find((n) => n.attributes.role === 'alert')?.textContent,
  };
}

const RETRY = 'Check your connection and try again.';
const GONE = 'Some of these items no longer exist. Reload the page and try again.';

for (const [kind, where, failed] of [
  ['phase', 'Roadmap', 'Could not move the phase "Two". '],
  ['page', 'Design tab', 'Could not move the page “Two”. '],
] as const) {
  for (const [fault, next, order] of [
    ['not sent', RETRY, ['One', 'Two']],
    // The planner made the move, so reading the list again shows it.
    ['answer lost', RETRY, ['Two', 'One']],
    ['server error', RETRY, ['One', 'Two']],
    ['deleted elsewhere', GONE, ['One']],
  ] as const) {
    test(`${where}: a move that fails (${fault}) says so and shows the order the planner has`, async (t) => {
      unhandled.length = 0;
      const ui = await show(t, kind);
      assert.deepEqual(ui.shown(), ['One', 'Two']);
      ui.net.fault = fault;
      await ui.move();
      // The Design tab's message ends with its "×" (Dismiss) button.
      assert.equal(ui.alert()?.replace(/×$/, ''), failed + next);
      assert.deepEqual(ui.shown(), order);
      const sent = ui.net.asked.indexOf('POST /api/reorder');
      assert.ok(ui.net.asked.slice(sent + 1).some((a) => a.startsWith('GET /api/entities?') && a.includes(`kind=${kind}`)), 'the list was not read again');
      assert.deepEqual(unhandled, []);
    });
  }

  test(`${where}: trying the move again after a failure works and takes the message away`, async (t) => {
    unhandled.length = 0;
    const ui = await show(t, kind);
    ui.net.fault = 'not sent';
    await ui.move();
    assert.ok(ui.alert());
    ui.net.fault = 'none';
    await ui.move();
    assert.equal(ui.alert(), undefined);
    assert.deepEqual(ui.shown(), ['Two', 'One']);
    assert.deepEqual(unhandled, []);
  });
}
