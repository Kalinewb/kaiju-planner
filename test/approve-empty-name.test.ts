// Approve saves what is typed before it approves it, so with the name box emptied it must stop before saving:
// otherwise the name is lost and the record turns into 'Untitled'. The real form is drawn by React into just
// enough of a page and talks to a real server holding its records in memory.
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

const REFUSED = 'Give it a name before approving.';

/**
 * A saved project or feature open in its edit form, on a real, logged-in server. `net.sent` lists the changes the form
 * asked for. `open` draws the form from what is stored, so calling it again is a reload.
 */
async function form(t: TestContext, kind: 'project' | 'feature') {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') net.sent.push(`${init.method} ${url}`);
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const id = kind === 'project' ? project.id : store.create({ kind, project_id: project.id, data: { name: 'Login' } }).id;

  const { createRoot } = await import('react-dom/client');
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  async function open() {
    const opened = store.get(id);
    function Page() {
      const [entity, setEntity] = useState<Entity>(opened);
      return createElement('div', null, createElement(ToastHost),
        createElement(EntityEditor, { entity, kind, projectId: entity.project_id ?? undefined, onSaved: setEntity }));
    }
    const router = createMemoryRouter([{ path: '/', element: createElement(Page) }]);
    const box = doc.createElement('div');
    const root = createRoot(box);
    t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    await settle();

    const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
    const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
    const field = (key: string) => {
      const found = box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`);
      assert.ok(found, `no field "${key}" on screen: ${box.textContent}`);
      return props(found);
    };
    return {
      dialog,
      said: (role: 'status' | 'alert'): string[] => box.all().filter((n: any) => n.attributes.role === role).map((n: any) => n.textContent),
      value: (key: string) => field(key).value as string,
      async type(key: string, value: string) { await act(async () => field(key).onChange({ target: { value } })); },
      /** Presses a button, looking in the question on top when one is open. */
      async press(name: string) {
        const button = (dialog() ?? box).all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
        assert.ok(button, `no button "${name}" on screen: ${box.textContent}`);
        assert.ok(!props(button).disabled, `the button "${name}" is greyed out`);
        await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
        await settle();
      },
    };
  }
  return { store, id, net, open };
}

for (const [kind, name] of [['project', 'Garden'], ['feature', 'Login']] as const) {
  for (const [how, typed] of [['an empty name', ''], ['an empty name of only spaces', '   ']]) {
    test(`Approve on a ${kind} with ${how} saves nothing and says what to do`, async (t) => {
      const { store, id, net, open } = await form(t, kind);
      const before = store.get(id);
      const view = await open();
      await view.type('name', typed);
      await view.type('description', 'Not saved yet.');
      await view.press('Approve');
      await view.press('Yes, approve');

      assert.deepEqual(net.sent, [], 'no change request is sent');
      assert.deepEqual(store.get(id), before);
      assert.equal(store.get(id).title, name);
      assert.deepEqual(view.said('alert'), [REFUSED]);
      assert.deepEqual(view.said('status').filter(Boolean), []);
      assert.equal(view.dialog(), undefined);
      assert.equal(view.value('name'), typed, 'the fields stay as typed');
      assert.equal(view.value('description'), 'Not saved yet.');
      assert.equal((await open()).value('name'), name, 'the old name is there after a reload');
    });
  }

  test(`after the empty name is refused on a ${kind}, putting the name back lets it be approved and clears the line`, async (t) => {
    const { store, id, net, open } = await form(t, kind);
    const view = await open();
    await view.type('name', '');
    await view.press('Approve');
    await view.press('Yes, approve');
    await view.type('name', name);
    await view.press('Approve');
    await view.press('Yes, approve');

    assert.deepEqual(net.sent, [`POST /api/entities/${id}/approve`]);
    assert.equal(store.get(id).approved?.name, name);
    assert.deepEqual(view.said('alert'), []);
  });
}
