// Approve sends one approval, however often it is pressed before the planner answers. The real form is drawn by React
// into just enough of a page and talks to a real server; the approval answer can be held back.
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
  const net = { offline: null as null | string, sent: [] as string[], hold: null as null | Promise<void> };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const request = `${init?.method ?? 'GET'} ${url}`;
    if (!request.startsWith('GET ')) net.sent.push(request);
    if (request.startsWith('POST') && request.endsWith('/approve') && net.hold) await net.hold;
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
  const settle = screenSettler(box);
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
    dialog, named, props, settle,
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

// While a reply is held the screen cannot "settle", so give it a moment instead.
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const holdReply = () => { let release!: () => void; const hold = new Promise<void>((r) => { release = r; }); return { hold, release }; };
const approves = (sent: string[]) => sent.filter((r) => r.endsWith('/approve'));

for (const typed of [false, true]) {
  test(`${typed ? 'a changed' : 'an unchanged'} record is approved once when Approve is pressed again while waiting`, async (t) => {
    const { store, feature, net, view } = await form(t);
    if (typed) await view.type('description', NEW);
    const { hold, release } = holdReply();
    net.hold = hold;
    await view.press('Approve');
    const [yes] = view.named('Yes, approve', view.dialog());
    const onClick = view.props(yes).onClick;
    await act(async () => { onClick({ preventDefault() {}, stopPropagation() {} }); });
    await tick();
    // The planner has not answered: everything that could send something is greyed out, and the screen says why.
    for (const name of ['Save', 'Delete']) assert.ok(view.props(view.named(name)[0]).disabled, `${name} is greyed out`);
    assert.ok(view.props((view.named('Approve')[0] ?? view.named('Approve these changes')[0])).disabled, 'Approve is greyed out');
    assert.match(view.text(), /Approving…/);
    // A second press of the question's button, and of the others, sends nothing more.
    await act(async () => { onClick({ preventDefault() {}, stopPropagation() {} }); });
    await tick();
    release();
    await view.settle();
    await view.settle();
    const approvals = approves(net.sent);
    assert.equal(approvals.length, 1, net.sent.join(', '));
    assert.equal(net.sent.filter((r) => r.startsWith('PATCH')).length, typed ? 1 : 0);
    assert.equal(store.get(feature.id).approved?.description, typed ? NEW : OLD);
    assert.doesNotMatch(view.text(), /Approving…/);
  });
}

test('after a failed approval the buttons work again, the typed text stays and a retry approves', async (t) => {
  const { store, feature, net, view } = await form(t);
  await view.type('description', NEW);
  net.offline = `POST /api/entities/${feature.id}/approve`;
  await view.press('Approve');
  await view.press('Yes, approve');
  assert.equal(approves(net.sent).length, 1);
  assert.deepEqual(view.said('alert'), [OFFLINE]);
  assert.equal(view.value('description'), NEW);
  assert.doesNotMatch(view.text(), /Approving…/);
  for (const name of ['Save', 'Delete', 'Approve']) assert.ok(!view.props(view.named(name)[0]).disabled, `${name} works again`);
  net.offline = null;
  await view.press('Approve');
  await view.press('Yes, approve');
  assert.equal(approves(net.sent).length, 2);
  assert.equal(store.get(feature.id).approved?.description, NEW);
  assert.deepEqual(view.said('alert'), []);
});
