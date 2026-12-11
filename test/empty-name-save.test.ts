// Saving a project or a feature with its name erased writes nothing, never says "Saved.", and says what to do at the
// name box and by the Save button. The real form is drawn by React into just enough of a page and talks to a real
// server holding its records in memory.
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

/** A saved project or feature open in its edit form, on a real, logged-in server. `net.sent` lists the changes asked for. */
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

  const opened = store.get(id);
  function Page() {
    const [entity, setEntity] = useState<Entity>(opened);
    return createElement('div', null, createElement(ToastHost),
      createElement(EntityEditor, { entity, kind, projectId: entity.project_id ?? undefined, onSaved: setEntity }));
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
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  const field = (key: string) => props(elements().find((n) => props(n)?.id === `f-${key}`));
  const button = () => props(elements().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Save'));
  /** The text of whatever an element says describes it. */
  const described = (ids: string | undefined): string[] => (ids?.split(' ') ?? []).map((id) => elements().find((n) => props(n)?.id === id)?.textContent);
  return {
    store, id, net, field, button, described,
    said: (role: 'status' | 'alert'): string[] => box.all().filter((n: any) => n.attributes.role === role).map((n: any) => n.textContent).filter(Boolean),
    text: () => box.textContent as string,
    async type(key: string, value: string) { await act(async () => field(key).onChange({ target: { value } })); },
    /** Sends the form itself, which is more than a greyed-out button lets a person do. */
    async send() {
      await act(async () => props(elements().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }));
      await settle();
    },
  };
}

for (const [kind, other] of [['project', 'vision'], ['feature', 'description']] as const) {
  for (const [how, typed] of [['an empty name', ''], ['a name of only spaces', '   ']]) {
    test(`Save on a ${kind} with ${how} writes nothing and says what to do`, async (t) => {
      const view = await form(t, kind);
      const before = view.store.get(view.id);
      await view.type(other, 'Typed, not saved yet.');
      await view.type('name', typed);

      const message = `Give the ${kind} a name`;
      assert.deepEqual(view.described(view.field('name')['aria-describedby']), [`${message}.`], 'at the name box');
      assert.equal(view.field('name')['aria-invalid'], true);
      assert.equal(view.button().disabled, true);
      assert.deepEqual(view.described(view.button()['aria-describedby']), [`${message}. Everything else can be left empty.`], 'by Save');

      await view.send();
      assert.deepEqual(view.net.sent, [], 'no change request is sent');
      assert.deepEqual(view.store.get(view.id), before);
      assert.doesNotMatch(view.text(), /Saved\./);
      assert.deepEqual(view.said('status'), []);
      assert.equal(view.field('name').value, typed);
      assert.equal(view.field(other).value, 'Typed, not saved yet.');
    });
  }

  test(`putting the name back on a ${kind} clears both messages and saves everything typed`, async (t) => {
    const view = await form(t, kind);
    await view.type(other, 'Typed, not saved yet.');
    await view.type('name', '');
    await view.type('name', 'Orchard');
    assert.equal(view.field('name')['aria-invalid'], undefined);
    assert.equal(view.field('name')['aria-describedby'], undefined);
    assert.doesNotMatch(view.text(), /a name\./);

    await view.send();
    assert.equal(view.store.get(view.id).title, 'Orchard');
    assert.equal(view.store.get(view.id).data[other], 'Typed, not saved yet.');
    assert.deepEqual(view.said('status'), ['Saved.×']);
  });
}
