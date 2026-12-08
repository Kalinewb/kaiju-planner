// The two buttons on the record form that could cost the owner their text. Approve saves what is typed before it
// approves it, and deleting a record that others use asks first. The real form is drawn by React into just enough
// of a page and talks to a real server holding its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { Entity } from '../shared/schema.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what this form also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

const OLD = 'People sign in with a password.';
const NEW = 'People sign in with a password or a passkey.';
const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";

/**
 * A saved feature open in its edit form, on a real, logged-in server. `net.sent` lists the changes the form asked for,
 * in order, and `net.offline` drops the matching one. `before` runs ahead of the form being drawn.
 */
async function form(t: TestContext, before: (store: Store, feature: Entity) => void = () => {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { offline: null as null | string, sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const request = `${init?.method ?? 'GET'} ${url}`;
    if (!request.startsWith('GET ')) net.sent.push(request);
    if (net.offline && request.startsWith(net.offline)) throw new TypeError('fetch failed');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login', description: OLD } });
  before(store, feature);
  const opened = store.get(feature.id);

  // Like the screens that hold the form: it is given the record as last saved, and closes once the record is deleted.
  function Page() {
    const [entity, setEntity] = useState<Entity | null>(opened);
    return createElement('div', null, createElement(ToastHost),
      entity && createElement(EntityEditor, { entity, kind: 'feature', projectId: project.id, onSaved: setEntity, onDeleted: () => setEntity(null) }));
  }
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(Page) }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  const named = (name: string, within: any = box): any[] => within.all().filter((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
  const field = (key: string) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`);
    assert.ok(found, `no field "${key}" on screen: ${box.textContent}`);
    return props(found);
  };
  const view = {
    dialog, named,
    text: () => box.textContent as string,
    said: (role: 'status' | 'alert'): string[] => box.all().filter((n: any) => n.attributes.role === role).map((n: any) => n.textContent),
    value: (key: string) => field(key).value as string,
    async type(key: string, value: string) { await act(async () => field(key).onChange({ target: { value } })); },
    /** Presses a button, looking in the question on top when one is open. */
    async press(name: string) {
      const [button] = named(name, dialog() ?? box);
      assert.ok(button, `no button "${name}" on screen: ${box.textContent}`);
      assert.ok(!props(button).disabled, `the button "${name}" is greyed out`);
      await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
  };
  return { store, project, feature: opened, net, view };
}

test("Approve saves the typed text first, then 'Yes, approve' approves that text", async (t) => {
  const { store, feature, net, view } = await form(t);
  await view.type('description', NEW);
  await view.press('Approve');
  assert.match(view.dialog().textContent, /Approve this feature\?/);
  assert.deepEqual(net.sent, [], 'nothing is sent until the question is answered');
  await view.press('Yes, approve');

  assert.deepEqual(net.sent, [`PATCH /api/entities/${feature.id}`, `POST /api/entities/${feature.id}/approve`]);
  const now = store.get(feature.id);
  assert.equal(now.data.description, NEW);
  assert.equal(now.approved?.description, NEW);
  assert.equal(view.value('description'), NEW);
  assert.equal(view.dialog(), undefined);
  assert.deepEqual(view.said('alert'), []);
});

test('when the save fails, nothing is approved, the typed text stays and the reason is shown', async (t) => {
  const { store, feature, net, view } = await form(t);
  await view.type('description', NEW);
  net.offline = `PATCH /api/entities/${feature.id}`;
  await view.press('Approve');
  await view.press('Yes, approve');

  assert.deepEqual(net.sent, [`PATCH /api/entities/${feature.id}`], 'no approve request is sent');
  assert.deepEqual(view.said('alert'), [OFFLINE]);
  assert.deepEqual(view.said('status').filter(Boolean), []);
  assert.equal(view.value('description'), NEW);
  assert.deepEqual(store.get(feature.id), feature);
});

test('when the approval fails after a good save, the reason is shown and the record stays unapproved', async (t) => {
  const { store, feature, net, view } = await form(t);
  await view.type('description', NEW);
  net.offline = `POST /api/entities/${feature.id}/approve`;
  await view.press('Approve');
  await view.press('Yes, approve');

  assert.deepEqual(net.sent, [`PATCH /api/entities/${feature.id}`, `POST /api/entities/${feature.id}/approve`]);
  assert.deepEqual(view.said('alert'), [OFFLINE]);
  assert.deepEqual(view.said('status').filter(Boolean), [], 'no message says it worked');
  const now = store.get(feature.id);
  assert.equal(now.data.description, NEW);
  assert.ok(!now.approved);
  assert.equal(view.value('description'), NEW);
  assert.equal(view.named('Approve').length, 1, 'it can be approved again');
});

test("deleting a feature that has a task asks first; Cancel keeps it, 'Delete anyway' can be undone", async (t) => {
  const { store, project, feature, view } = await form(t, (s, f) => {
    s.approve(f.id);
    s.create({ kind: 'task', project_id: f.project_id!, data: { name: 'Draw the sign-in page', feature_id: f.id } });
  });
  const task = () => store.list({ project_id: project.id, kind: 'task' })[0];
  const before = { feature, task: task() };
  assert.equal(before.task.data.feature_id, feature.id);
  const ask = async () => {
    await view.press('Delete');
    await view.press('Delete');
    const question = view.dialog();
    assert.match(question.textContent, /Delete "Login"\?/);
    assert.match(question.textContent, /they stay but lose the connection/);
    assert.deepEqual(question.all().filter((n: any) => n.nodeName === 'LI').map((n: any) => n.textContent), ['Draw the sign-in page (Related feature)']);
    assert.equal(view.named('Delete anyway', question).length, 1);
  };

  await ask();
  await view.press('Cancel');
  assert.equal(view.dialog(), undefined);
  assert.deepEqual({ feature: store.get(feature.id), task: task() }, before);
  assert.equal(view.value('description'), OLD);

  await ask();
  await view.press('Delete anyway');
  assert.equal(view.dialog(), undefined);
  assert.deepEqual(store.list({ project_id: project.id, kind: 'feature' }), []);
  assert.equal(task().id, before.task.id);
  assert.equal(task().data.name, 'Draw the sign-in page');
  assert.ok(!task().data.feature_id, 'the task no longer points at the feature');
  assert.ok(view.said('status').some((m) => m.startsWith('Deleted "Login"')), view.text());

  await view.press('Undo');
  // As they were: only the time of the last change may differ.
  const same = (e: Entity) => ({ ...e, updated_at: undefined });
  assert.deepEqual(same(store.get(feature.id)), same(before.feature));
  assert.deepEqual(same(task()), same(before.task));
  assert.ok(view.said('status').some((m) => m.startsWith('Restored "Login".')), view.text());
});
