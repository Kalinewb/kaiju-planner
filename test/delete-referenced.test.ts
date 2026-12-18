// K-118: the question for deleting a record that others use lists those records AND still says the record moves to
// the trash and can be undone or restored. A project keeps its own sentence. The real form is drawn by React into
// just enough of a page and talks to a real server holding its records in memory.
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
import { screenSettler } from './settle.ts';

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

const { EntityEditor } = await import('../web/src/EntityEditor.tsx');
const { ToastHost, dismiss } = await import('../web/src/toast.tsx');

const TRASH = /moves to the trash/;
const UNDO = /you can undo it right after or restore it later from the Trash page/;

/** The edit form of one record, on a real, logged-in server. `make` makes the records; it returns the one to open. */
async function form(t: TestContext, kind: 'feature' | 'project', make: (store: Store, project: Entity) => Entity) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const opened = store.get(make(store, project).id);

  function Page() {
    const [entity, setEntity] = useState<Entity | null>(opened);
    return createElement('div', null, createElement(ToastHost),
      entity && createElement(EntityEditor, { entity, kind, projectId: kind === 'project' ? undefined : project.id, onSaved: setEntity, onDeleted: () => setEntity(null) }));
  }
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(Page) }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = screenSettler(box);
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  const named = (name: string, within: any = box): any[] => within.all().filter((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
  return {
    dialog, named,
    async press(name: string) {
      const [button] = named(name, dialog() ?? box);
      assert.ok(button, `no button "${name}" on screen: ${box.textContent}`);
      await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
  };
}

test('the question for a record that others use lists them and still says it goes to the trash and can be undone', async (t) => {
  const view = await form(t, 'feature', (store, project) => {
    const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login' } });
    store.create({ kind: 'task', project_id: project.id, data: { name: 'Draw the sign-in page', feature_id: feature.id } });
    return feature;
  });
  // The first press asks plainly; the server then says the record is used, and the second press asks again with the list.
  await view.press('Delete');
  assert.equal(view.named('Delete anyway', view.dialog()).length, 0, 'the plain question comes first');
  await view.press('Delete');
  const question = view.dialog();
  assert.equal(view.named('Delete anyway', question).length, 1);
  const text: string = question.textContent;
  assert.match(text, TRASH);
  assert.match(text, UNDO);
  assert.match(text, /These records use it/);
  assert.deepEqual(question.all().filter((n: any) => n.nodeName === 'LI').map((n: any) => n.textContent), ['Task: Draw the sign-in page']);
  assert.ok(!/Everything inside this project/.test(text), 'the project sentence is for projects only');
});

test('a project is told that everything inside goes with it and the trash sentence is still there', async (t) => {
  const view = await form(t, 'project', (store, project) => {
    store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login' } });
    return project;
  });
  await view.press('Delete');
  const text: string = view.dialog().textContent;
  assert.match(text, TRASH);
  assert.match(text, UNDO);
  assert.match(text, /Everything inside this project goes with it/);
});

test('the trash sentence is shown in both cases, not only when nothing uses the record', () => {
  const source = readFileSync(new URL('../web/src/EntityEditor.tsx', import.meta.url), 'utf8');
  assert.equal(source.split('It moves to the trash').length - 1, 1, 'one sentence, shown whether or not records use it');
});
