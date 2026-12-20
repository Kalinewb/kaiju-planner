// K-338: a delete that fails closes the question and says so in view, with the typed text kept; a second try works;
// two quick confirms send one DELETE; a record already deleted elsewhere says so. The real form talks to a real server.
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


type Mode = 'ok' | 'offline' | 'fault';
async function form(t: TestContext, make: (store: Store, project: Entity) => Entity) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  const state = { mode: 'ok' as Mode, deletes: 0, hold: null as null | Promise<void> };
  globalThis.fetch = async (url, init) => {
    const isDelete = init?.method === 'DELETE' && String(url).includes('/entities/');
    if (isDelete) {
      state.deletes++;
      if (state.hold) await state.hold;
      if (state.mode === 'offline') throw new TypeError('Failed to fetch');
      if (state.mode === 'fault') return new Response(JSON.stringify({ error: 'Something went wrong on the planner.' }), { status: 500 });
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const opened = store.get(make(store, project).id);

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
  const settle = screenSettler(box);
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  const named = (name: string, within: any = box): any[] => within.all().filter((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
  const click = (button: any) => props(button).onClick({ preventDefault() {}, stopPropagation() {} });
  return {
    box, dialog, named, state, store, settle,
    alert: (): string => box.all().filter((n: any) => n.attributes.role === 'alert').map((n: any) => n.textContent).join(' | '),
    async type(text: string) {
      const input = box.all().find((n: any) => n.nodeName === 'INPUT' && props(n).onChange && props(n).value === 'Login');
      assert.ok(input, 'the name field');
      await act(async () => props(input).onChange({ target: { value: text } }));
      return () => props(input).value as string;
    },
    async press(name: string) {
      const [button] = named(name, dialog() ?? box);
      assert.ok(button, `no button "${name}" on screen: ${box.textContent}`);
      await act(async () => { await click(button); });
      await settle();
    },
  };
}

const make = (store: Store, project: Entity) => store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login' } });

for (const mode of ['offline', 'fault'] as const) {
  test(`a delete that fails (${mode}) closes the question, says why in view, keeps typed text, and a second try works with Undo`, async (t) => {
    const view = await form(t, make);
    const text = await view.type('Login page, still drafting');
    view.state.mode = mode;
    await view.press('Delete');
    await view.press('Delete');
    assert.equal(view.dialog(), undefined, 'no question is left open');
    const said = view.alert();
    assert.match(said, /“Login” was not deleted\./);
    assert.match(said, /Press Delete to try again\./);
    assert.match(said, mode === 'offline' ? /Can't reach your planner/ : /Something went wrong on the planner/);
    assert.equal(text(), 'Login page, still drafting', 'what was typed is still there');

    view.state.mode = 'ok';
    await view.press('Delete');
    await view.press('Delete');
    assert.equal(view.state.deletes, 2, 'one request per confirmed delete: the failed one and the one that worked');
    assert.ok(view.box.textContent.includes('Deleted “Login”'), 'the success message is shown');
    assert.ok(view.named('Undo').length === 1, 'Undo is offered');
  });
}

test('two quick confirms send one DELETE', async (t) => {
  const view = await form(t, make);
  await view.press('Delete');
  let release!: () => void;
  view.state.hold = new Promise<void>((r) => { release = r; });
  const [confirm] = view.named('Delete', view.dialog());
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  await act(async () => { props(confirm).onClick({ preventDefault() {}, stopPropagation() {} }); props(confirm).onClick({ preventDefault() {}, stopPropagation() {} }); });
  assert.equal(view.state.deletes, 1);
  await act(async () => { release(); await view.settle(); });
  assert.equal(view.state.deletes, 1, 'still one request once it is answered');
});

test('a record already deleted elsewhere says so and points to the Trash', async (t) => {
  let id = '';
  const view = await form(t, (store, project) => { const e = make(store, project); id = e.id; return e; });
  view.store.remove(id, { force: true } as any);
  await view.press('Delete');
  await view.press('Delete');
  assert.equal(view.dialog(), undefined);
  const said = view.alert();
  assert.match(said, /already deleted somewhere else/);
  assert.match(said, /Trash/);
  assert.ok(!/^Not found$/i.test(said));
});

test('the question for a record that others use still opens, and Delete anyway still deletes', async (t) => {
  const view = await form(t, (store, project) => {
    const feature = make(store, project);
    store.create({ kind: 'task', project_id: project.id, data: { name: 'Draw the sign-in page', feature_id: feature.id } });
    return feature;
  });
  await view.press('Delete');
  await view.press('Delete');
  assert.equal(view.named('Delete anyway', view.dialog()).length, 1);
  assert.equal(view.alert(), '');
  await view.press('Delete anyway');
  assert.equal(view.dialog(), undefined);
  assert.ok(view.box.textContent.includes('Deleted “Login”'));
  assert.equal(view.named('Undo').length, 1);
});
