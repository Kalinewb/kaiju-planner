// Saving an edit panel sends only what was changed in it, so a value changed meanwhile (for example by Claude) is not
// put back, nor marked as the owner's. The real form is drawn by React into just enough of a page and talks to a real
// server holding its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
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
import { changedFields } from '../web/src/unsaved.ts';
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
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { dismiss } = await load('../web/src/toast.tsx');

test('only changed fields and marks are picked out, and clearing one counts as a change', () => {
  const loaded = { data: { name: 'Login', description: 'Old', problem: 'Slow' }, flags: { problem: 'clarify', description: 'undecided' } };
  assert.deepEqual(changedFields(loaded, loaded), { data: {}, flags: {} });
  assert.deepEqual(
    changedFields(loaded, { data: { name: 'Login', description: 'New', problem: '' }, flags: { description: 'undecided', name: 'clarify' } }),
    { data: { description: 'New', problem: '' }, flags: { problem: null, name: 'clarify' } });
  // A field never filled in reads as empty, and a list that was never chosen from as its first choice.
  assert.deepEqual(changedFields({ data: {}, flags: {} }, { data: { description: '', type: 'Bug' }, flags: {} }, { type: 'Bug' }), { data: {}, flags: {} });
});

/** A logged-in server, and the edit form for a feature of it (or for a new one). The form is not told of later changes. */
async function planner(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const sent: { request: string; body: any }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') sent.push({ request: `${init.method} ${url}`, body: JSON.parse(String(init.body)) });
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const { createRoot } = await import('react-dom/client');
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });

  async function open(id?: string) {
    const entity = id ? store.get(id) : undefined;
    const router = createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { entity, kind: 'feature', projectId: project.id, onSaved: () => {} }) }]);
    const box = doc.createElement('div');
    const root = createRoot(box);
    t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    await settle();
    const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
    const find = (what: (p: any, n: any) => boolean): any => {
      const found = box.all().find((n: any) => n.nodeType === 1 && what(props(n) ?? {}, n));
      assert.ok(found, `not on screen: ${box.textContent}`);
      return props(found);
    };
    const run = async (f: () => unknown) => { await act(async () => { await f(); }); await settle(); };
    return {
      type: (key: string, value: string) => run(() => find((p) => p.id === `f-${key}`).onChange({ target: { value } })),
      clearMark: () => run(() => find((_, n) => n.nodeName === 'BUTTON' && n.textContent === 'Clear mark').onClick()),
      save: () => run(() => find((_, n) => n.nodeName === 'FORM').onSubmit({ preventDefault() {} })),
    };
  }
  return { store, project, sent, open };
}

type Planner = Awaited<ReturnType<typeof planner>>;
const feature = ({ store, project }: Planner, data: Record<string, string> = {}) =>
  store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login', description: 'Old', ...data } });
const byClaude = (store: Store, id: string, data: Record<string, string>) =>
  store.update(id, { data, flags: { problem: 'undecided' }, prov: Object.fromEntries(Object.keys(data).map((k) => [k, 'ai' as const])), actor: 'Claude Code' });

test('a field changed elsewhere and left alone here survives the save, and stays marked as Claude’s', async (t) => {
  const server = await planner(t);
  const { id } = feature(server);
  const form = await server.open(id);
  byClaude(server.store, id, { description: 'Newer' });
  await form.type('problem', 'Typed here');
  await form.save();

  const now = server.store.get(id);
  assert.deepEqual([now.data.description, now.data.problem], ['Newer', 'Typed here']);
  assert.deepEqual([now.prov.description, now.prov.problem], ['ai', 'user']);
  assert.equal(now.flags.problem, 'undecided', 'a mark added elsewhere stays');
});

test('saving a form where nothing was changed overwrites nothing', async (t) => {
  const server = await planner(t);
  const { id } = feature(server);
  const form = await server.open(id);
  const newer = byClaude(server.store, id, { name: 'Sign in', description: 'Newer' });
  await form.type('description', 'Typed');
  await form.type('description', 'Old'); // and taken back
  await form.save();

  const now = server.store.get(id);
  assert.deepEqual([now.data, now.flags, now.prov], [newer.data, newer.flags, newer.prov]);
});

test('an emptied field and a cleared mark are saved', async (t) => {
  const server = await planner(t);
  const { id } = feature(server);
  server.store.update(id, { flags: { description: 'clarify' } });
  const form = await server.open(id);
  await form.type('description', '');
  await form.clearMark();
  await form.save();

  const now = server.store.get(id);
  assert.equal(now.data.description, '');
  assert.deepEqual(now.flags, {});
});

test('creating a record sends everything typed, as before', async (t) => {
  const server = await planner(t);
  const form = await server.open();
  await form.type('name', 'Dark mode');
  await form.type('description', '');
  await form.save();

  assert.deepEqual(server.sent.map((s) => [s.request, s.body]), [['POST /api/entities', { kind: 'feature', project_id: server.project.id, data: { name: 'Dark mode', description: '' }, flags: {} }]]);
});
