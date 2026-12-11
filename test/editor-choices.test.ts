// The edit panels of a task and of a documentation page show the roadmap phase and the feature they already point to.
// The real pages are drawn by React into just enough of a page and talk to a real server holding its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => {
  const n = new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
  // As in a browser, an option's value is its value attribute: React compares it to pick what is shown as chosen.
  if (n.nodeName === 'OPTION') Object.defineProperty(n, 'value', { get: () => n.attributes.value ?? n.textContent, set: (v) => { n.attributes.value = String(v); } });
  return n;
};
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Kanban } = await load('../web/src/planning.tsx');
const { Collection } = await load('../web/src/pages-misc.tsx');
const { dismiss } = await load('../web/src/toast.tsx');

/** A logged-in server with a project, two roadmap phases, and one approved and two unapproved features. */
async function planner(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const sent: any[] = [];
  let failPhases = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (failPhases && String(url).includes('kind=phase')) return new Response(JSON.stringify({ error: 'The roadmap could not be read.' }), { status: 500 });
    if (init.method && init.method !== 'GET') sent.push(JSON.parse(String(init.body)));
    return app.request(String(url), { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, name: string, more: Record<string, string> = {}) => store.create({ kind, project_id: project.id, data: { name, ...more } });
  const phase = make('phase', 'Foundation');
  make('phase', 'Polish');
  const approved = make('feature', 'Sign in');
  store.approve(approved.id, 'owner');
  const unapproved = make('feature', 'Dark mode');
  make('feature', 'Offline use');

  const { createRoot } = await import('react-dom/client');
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!] ?? {};

  /** Draws the page, and presses the button that opens the record's edit panel (or the one for a new record). */
  async function open(screen: any, button: string) {
    const outlet = createElement(Outlet, { context: { project, reload() {} } });
    const router = createMemoryRouter([{ path: '/', element: outlet, children: [{ index: true, element: screen }] }]);
    const box = doc.createElement('div');
    const root = createRoot(box);
    t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    await settle();
    const find = (what: (p: any, n: any) => boolean): any => {
      const found = box.all().find((n: any) => n.nodeType === 1 && what(props(n), n));
      assert.ok(found, `not on screen: ${box.textContent}`);
      return found;
    };
    const run = async (f: () => unknown) => { await act(async () => { await f(); }); await settle(); };
    const press = (text: string) => run(() => props(find((_, n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(text))).onClick());
    if (button) await press(button);
    const choices = (key: string) => find((p) => p.id === `f-${key}`).options.map((o: any) => o.textContent);
    return {
      box, press, choices,
      selected: (key: string) => find((p) => p.id === `f-${key}`).options.find((o: any) => o.selected)?.textContent,
      type: (key: string, value: string) => run(() => props(find((p) => p.id === `f-${key}`)).onChange({ target: { value } })),
      // The task board has a quick-add form too: this is the panel's, the one holding the name field.
      save: () => run(() => props(find((_, n) => n.nodeName === 'FORM' && n.all().some((x: any) => props(x).id === 'f-name'))).onSubmit({ preventDefault() {} })),
    };
  }
  return { store, make, sent, open, phase, approved, unapproved, failPhases: (v: boolean) => { failPhases = v; } };
}

test('a task shows its saved phase and unapproved feature, and saving keeps both', async (t) => {
  const server = await planner(t);
  const { id } = server.make('task', 'Pick colours', { phase_id: server.phase.id, feature_id: server.unapproved.id });
  const form = await server.open(createElement(Kanban), 'Pick colours');

  assert.equal(form.selected('phase_id'), 'Foundation');
  assert.equal(form.selected('feature_id'), 'Dark mode (not approved)');
  assert.deepEqual(form.choices('feature_id'), ['None', 'Sign in', 'Dark mode (not approved)']);
  assert.deepEqual(form.choices('phase_id'), ['None', 'Foundation', 'Polish']);

  await form.type('description', 'Warm ones');
  await form.save();
  assert.deepEqual(server.sent, [{ data: { description: 'Warm ones' }, flags: {} }]);
  const now = server.store.get(id)!;
  assert.deepEqual([now.data.phase_id, now.data.feature_id], [server.phase.id, server.unapproved.id]);
});

test('choosing “None” clears a task’s phase and unapproved feature', async (t) => {
  const server = await planner(t);
  const { id } = server.make('task', 'Pick colours', { phase_id: server.phase.id, feature_id: server.unapproved.id });
  const form = await server.open(createElement(Kanban), 'Pick colours');
  await form.type('phase_id', '');
  await form.type('feature_id', '');
  assert.deepEqual(form.choices('feature_id'), ['None', 'Sign in', 'Dark mode (not approved)'], 'it can be chosen again before saving');
  await form.save();

  const now = server.store.get(id)!;
  assert.deepEqual([now.data.phase_id, now.data.feature_id], ['', '']);
});

test('a new task is offered approved features only', async (t) => {
  const server = await planner(t);
  const form = await server.open(createElement(Kanban), 'New task (with details)');
  assert.deepEqual(form.choices('feature_id'), ['None', 'Sign in']);
  assert.deepEqual(form.choices('phase_id'), ['None', 'Foundation', 'Polish']);
});

test('a documentation page shows its saved phase, and saving keeps it', async (t) => {
  const server = await planner(t);
  const { id } = server.make('doc', 'Plan for the start', { phase_id: server.phase.id });
  const form = await server.open(createElement(Collection, { kind: 'doc' }), 'Plan for the start');
  assert.equal(form.selected('phase_id'), 'Foundation');

  await form.type('body', 'First steps');
  await form.save();
  assert.deepEqual(server.sent, [{ data: { body: 'First steps' }, flags: {} }]);
  assert.equal(server.store.get(id)!.data.phase_id, server.phase.id);
});

test('when the roadmap cannot be read, both pages say so and Try again loads them', async (t) => {
  const server = await planner(t);
  server.make('doc', 'Plan for the start');
  server.make('task', 'Pick colours');
  for (const [screen, record] of [[createElement(Kanban), 'Pick colours'], [createElement(Collection, { kind: 'doc' }), 'Plan for the start']] as const) {
    server.failPhases(true);
    const page = await server.open(screen, '');
    assert.match(page.box.textContent, /The roadmap could not be read\./);
    server.failPhases(false);
    await page.press('Try again');
    assert.match(page.box.textContent, new RegExp(record));
  }
});
