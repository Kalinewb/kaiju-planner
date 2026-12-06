// Pressing Undo after deleting a record, a comment or a relationship brings back the same one. The real screens are
// drawn by React into just enough of a page and talk to a real server holding its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent, ReactNode } from 'react';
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

// The shared page, plus what these screens also ask of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Kanban, Dependencies } = await load('../web/src/planning.tsx');
const { Comments } = await load('../web/src/comments.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

/** A real, logged-in server with one project, which the web app's requests go to. `net.offline` drops matching requests. */
async function server(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { offline: null as null | string };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (net.offline && `${init?.method} ${url}`.startsWith(net.offline)) throw new TypeError('fetch failed');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  return { store, project, make, net };
}

/** Draws one screen inside the project, with the corner messages, and lets you use it. */
async function show(t: TestContext, project: object, screen: FunctionComponent) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(ToastHost), createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: createElement(screen) }] }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  // A change makes every list read again a moment later, so wait that out before looking.
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const text = () => box.textContent as string;
  const named = (name: string, within: any = box): any[] => within.all().filter((n: any) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
  const dialog = () => all().filter((n) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  return {
    text, named, dialog,
    /** The words of the corner messages and the form errors, by role. */
    said: (role: 'status' | 'alert') => all().filter((n) => n.attributes.role === role).map((n) => n.textContent as string),
    /** Presses a button, looking in the question on top when one is open. */
    async press(name: string) {
      const [button] = named(name, dialog() ?? box);
      assert.ok(button, `no button "${name}" on screen: ${text()}`);
      await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
  };
}
type View = Awaited<ReturnType<typeof show>>;

/** A task, deleted from its edit form on the Tasks screen. */
async function record(t: TestContext) {
  const s = await server(t);
  const task = s.make('task', { name: 'Water the beds', description: 'Every morning, before the sun is high.' });
  const view = await show(t, s.project, Kanban);
  const stored = () => s.store.list({ project_id: s.project.id, kind: 'task' });
  const before = stored();
  return {
    ...s, view, stored, before,
    message: 'Deleted "Water the beds"', restored: 'Restored "Water the beds".',
    async remove() {
      await view.press('Water the beds');
      await view.press('Delete');
      assert.match(view.dialog().textContent, /Delete "Water the beds"\?/);
      await view.press('Delete');
    },
    onScreen: () => view.named('Water the beds').length,
    async backWithText(v: View) {
      assert.equal(stored()[0].id, task.id);
      assert.deepEqual(stored()[0].data, task.data);
      await v.press('Water the beds');
      assert.ok(v.dialog(), 'the form opens again');
      const values = v.dialog().all().map((n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!]?.value);
      assert.ok(values.includes('Water the beds') && values.includes('Every morning, before the sun is high.'), 'the form shows the text again');
    },
  };
}

/** A comment, deleted from the Comments list of a feature. */
async function comment(t: TestContext) {
  const s = await server(t);
  const feature = s.make('feature', { name: 'Login' });
  s.store.addComment(feature.id, 'Ask about passkeys first.');
  const view = await show(t, s.project, () => createElement(Comments, { entityId: feature.id }));
  const stored = () => s.store.comments(feature.id);
  const before = stored();
  return {
    ...s, view, stored, before,
    message: 'Comment moved to the trash.', restored: 'Comment restored.',
    async remove() {
      await view.press('Delete comment');
      assert.match(view.dialog().textContent, /Delete this comment\?/);
      await view.press('Delete comment');
    },
    onScreen: () => view.text().split('Ask about passkeys first.').length - 1,
    async backWithText(v: View) { assert.match(v.text(), /Comments \(1\)/); },
  };
}

/** A relationship, removed on the Dependencies screen. */
async function relationship(t: TestContext) {
  const s = await server(t);
  const login = s.make('feature', { name: 'Login' }), search = s.make('feature', { name: 'Search' });
  s.store.addLink({ project_id: s.project.id, from_id: search.id, to_id: login.id, type: 'depends_on', confirmed: true });
  const view = await show(t, s.project, Dependencies);
  const stored = () => s.store.links(s.project.id);
  const before = stored();
  return {
    ...s, view, stored, before,
    message: 'Relationship moved to the trash.', restored: 'Relationship restored.',
    async remove() { await view.press('Remove'); },
    onScreen: () => view.named('Remove').length,
    async backWithText(v: View) { assert.match(v.text(), /"Search" needs "Login"/); },
  };
}

for (const [what, setUp] of [['record', record], ['comment', comment], ['relationship', relationship]] as const) {
  test(`a deleted ${what} comes back when Undo is pressed`, async (t) => {
    const c = await setUp(t);
    assert.equal(c.before.length, 1);
    assert.equal(c.onScreen(), 1);
    await c.remove();
    assert.equal(c.stored().length, 0);
    assert.equal(c.onScreen(), 0);
    assert.ok(c.view.said('status').some((m) => m.startsWith(c.message)), c.view.text());
    await c.view.press('Undo');
    // The same one: only the time of the last change may differ.
    const same = (rows: object[]) => rows.map((r) => ({ ...r, updated_at: undefined }));
    assert.deepEqual(same(c.stored()), same(c.before));
    assert.equal(c.onScreen(), 1);
    assert.ok(c.view.said('status').some((m) => m.startsWith(c.restored)), c.view.text());
    await c.backWithText(c.view);
  });

  test(`a ${what} that cannot be restored says why, not that it was restored`, async (t) => {
    const c = await setUp(t);
    await c.remove();
    // Emptied from the trash somewhere else while Undo was still on screen.
    const [row] = c.store.trash(c.project.id);
    c.store.purgeTrash();
    let why = '';
    assert.throws(() => c.store.restore(row.id), (x: Error) => !!(why = x.message));
    await c.view.press('Undo');
    assert.ok(c.view.said('alert').some((m) => m.startsWith(why)), c.view.text());
    assert.ok(!c.view.text().includes(c.restored), c.view.text());
    assert.equal(c.stored().length, 0);
    assert.equal(c.onScreen(), 0);
  });
}

test('a comment that cannot be deleted stays, says so, and can be tried again', async (t) => {
  const c = await comment(t);
  c.net.offline = 'DELETE /api/comments/';
  await c.remove();
  assert.deepEqual(c.view.said('alert'), ["Could not delete the comment. Can't reach your planner right now. Check your connection, then try again. Press Delete to try again."]);
  assert.equal(c.view.dialog(), undefined);
  assert.equal(c.view.named('Undo').length, 0);
  assert.ok(!c.view.text().includes(c.message));
  assert.deepEqual(c.stored(), c.before);
  assert.equal(c.onScreen(), 1);
  c.net.offline = null;
  await c.remove();
  assert.deepEqual(c.view.said('alert'), []);
  assert.equal(c.stored().length, 0);
  assert.ok(c.view.said('status').some((m) => m.startsWith(c.message)), c.view.text());
});
