// Undo after a move or a status change: what it asks the planner for (shared/undoActions.ts), against a real server, and
// that the screens offer it. The pages are drawn by React into just enough of a page.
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
import type { Entity } from '../shared/schema.ts';
import { orderUndo, placeUndo, statusUndo } from '../shared/undoActions.ts';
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
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, scrollTo() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Kanban, Roadmap } = await load('../web/src/planning.tsx');
const { Structure } = await load('../web/src/structure.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');
const { api } = await load('../web/src/api.ts');

/** A real, logged-in server with one project, which the web app's requests go to. `net.offline` drops changes. */
async function planner(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { offline: false, sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') !== 'GET') {
      if (net.offline) throw new TypeError('fetch failed');
      net.sent.push(`${init.method} ${url}`);
    }
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const phases = () => store.list({ project_id: project.id, kind: 'phase' }).map((p) => p.id);
  return { store, net, project, add, phases };
}

test('status: Undo puts the earlier status back through the status route', async (t) => {
  const { store, net, add } = await planner(t);
  const task = add('task', { name: 'Paint the fence' });
  store.setStatus(task.id, 'In progress');
  const step = statusUndo(api, task, task.status, 'In progress')!;
  await step.run();
  assert.equal(store.get(task.id).status, task.status);
  assert.deepEqual(net.sent, [`POST /api/entities/${task.id}/status`]);
  assert.equal(step.done, `"Paint the fence" is back to ${task.status}.`);
});

test('status: going back to Completed is confirmed by pressing Undo', async (t) => {
  const { store, add } = await planner(t);
  const task = add('task', { name: 'Paint the fence' });
  store.setStatus(task.id, 'Completed', true);
  store.setStatus(task.id, 'In progress');
  await statusUndo(api, task, 'Completed', 'In progress')!.run();
  assert.equal(store.get(task.id).status, 'Completed');
});

test('status: a status changed again since is left alone', async (t) => {
  const { store, net, add } = await planner(t);
  const task = add('task', { name: 'Paint the fence' });
  store.setStatus(task.id, 'Testing');
  await assert.rejects(statusUndo(api, task, task.status, 'In progress')!.run(), /changed again since, so it was left as Testing\./);
  assert.equal(store.get(task.id).status, 'Testing');
  assert.deepEqual(net.sent, []);
});

test('status: when the planner refuses, its words are passed on and nothing changes', async (t) => {
  const { store, add } = await planner(t);
  const feature = add('feature', { name: 'Dark mode' }); // never approved
  const now = store.get(feature.id).status;
  // "Approved" needs an approval, which Undo cannot give.
  await assert.rejects(statusUndo(api, feature, 'Approved', now)!.run(), { message: 'A feature cannot be "Approved" until it is approved.' });
  assert.equal(store.get(feature.id).status, now);
});

test('status: a deleted record is said to be gone', async (t) => {
  const { store, add } = await planner(t);
  const task = add('task', { name: 'Paint the fence' });
  store.remove(task.id, true);
  await assert.rejects(statusUndo(api, task, task.status, 'In progress')!.run(), /restore it from the Trash/);
});

test('nothing to undo: no change, or no earlier status to go back to', () => {
  const item = { id: '1', kind: 'task', title: 'x' };
  assert.equal(statusUndo(api, item, 'Testing', 'Testing'), null);
  assert.equal(statusUndo(api, item, '', 'Testing'), null);
  assert.equal(placeUndo(api, item, 'a', 'a'), null);
  assert.equal(orderUndo({ list: async () => [], reorder: api.reorder }, 'x', ['a', 'b'], ['a', 'b']), null);
});

test('place: Undo moves a component back, and leaves one that was moved again', async (t) => {
  const { store, add } = await planner(t);
  const shed = add('part', { name: 'Shed' }); const house = add('part', { name: 'House' }); const yard = add('part', { name: 'Yard' });
  const lamp = add('part', { name: 'Lamp', parent_id: shed.id });
  const move = (to: string) => store.update(lamp.id, { data: { parent_id: to } });

  move(house.id);
  await placeUndo(api, lamp, shed.id, house.id)!.run();
  assert.equal(store.get(lamp.id).data.parent_id, shed.id);

  move(yard.id);
  await assert.rejects(placeUndo(api, lamp, shed.id, house.id)!.run(), /"Lamp" was moved again since/);
  assert.equal(store.get(lamp.id).data.parent_id, yard.id);
});

test('place: when the planner refuses the move back, the component stays where it is', async (t) => {
  const { store, add } = await planner(t);
  const shed = add('part', { name: 'Shed' }); const lamp = add('part', { name: 'Lamp', parent_id: shed.id });
  store.update(lamp.id, { data: { parent_id: '' } });
  store.update(shed.id, { data: { parent_id: lamp.id } }); // moving Lamp back would now make a loop
  await assert.rejects(placeUndo(api, lamp, shed.id, '')!.run(), (x: Error) => x.message.length > 0 && !/Error|undefined/.test(x.message));
  assert.equal(store.get(lamp.id).data.parent_id, '');
});

test('order: Undo restores the order, keeps a later addition, and leaves a newer order alone', async (t) => {
  const { store, add, phases } = await planner(t);
  const [a, b, c] = ['A', 'B', 'C'].map((name) => add('phase', { name }).id);
  const list = { list: async () => phases(), reorder: api.reorder };
  store.reorder([b, a, c]);
  const d = add('phase', { name: 'D' }).id;
  await orderUndo(list, 'B', [a, b, c], [b, a, c])!.run();
  assert.deepEqual(phases(), [a, b, c, d]);

  store.reorder([c, b, a, d]);
  await assert.rejects(orderUndo(list, 'B', [a, b, c], [b, a, c])!.run(), /order was changed again/);
  assert.deepEqual(phases(), [c, b, a, d]);
});

type Planner = Awaited<ReturnType<typeof planner>>;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws one screen inside the project, with the corner messages. */
async function show(t: TestContext, { project }: Planner, screen: unknown) {
  const { createRoot } = await import('react-dom/client');
  const context = { project, reload() {}, error: null, expState: {} };
  const frame = () => createElement('div', null, createElement(ToastHost), createElement(Outlet, { context }));
  const router = createMemoryRouter([{ element: createElement(frame), children: [{ path: '/', element: createElement(screen as any) }] }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 100; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  const labelled = (label: string) => elements().find((n) => props(n)?.['aria-label'] === label);
  const buttons = (words: string) => elements().filter((n) => n.nodeName === 'BUTTON' && (props(n)['aria-label'] ?? n.textContent) === words);
  const run = async (f: () => unknown) => { await act(async () => { await f(); }); await settle(); };
  return {
    elements, labelled, buttons,
    /** The corner messages, without the words on their buttons. */
    said: () => elements().filter((n) => n.attributes.class?.includes('enter-toast')).map((n) => n.childNodes[0].textContent as string),
    press: async (words: string) => { const [b] = buttons(words); assert.ok(b, `no button "${words}" on screen: ${box.textContent}`); await run(() => props(b).onClick({ preventDefault() {}, stopPropagation() {} })); },
    change: (label: string, value: string) => run(() => props(labelled(label)).onChange({ target: { value } })),
    fire: (n: any, handler: string, event: object) => run(() => props(n)[handler](event)),
  };
}

test('Tasks: a status change offers Undo, a second change replaces the offer, and Undo goes one step back', async (t) => {
  const p = await planner(t);
  const task = p.add('task', { name: 'Paint the fence' });
  const view = await show(t, p, Kanban);
  await view.change('Move Paint the fence', 'In progress');
  await view.change('Move Paint the fence', 'Testing');
  assert.deepEqual(view.said(), ['"Paint the fence" is now Testing.']);

  await view.press('Undo');
  assert.equal(p.store.get(task.id).status, 'In progress');
  assert.equal(props(view.labelled('Move Paint the fence')).value, 'In progress', 'the card is read again');
  assert.deepEqual(view.said(), ['"Paint the fence" is back to In progress.']);
});

test('Tasks: a lost connection says Undo failed, and Try again finishes it', async (t) => {
  const p = await planner(t);
  const task = p.add('task', { name: 'Paint the fence' });
  const view = await show(t, p, Kanban);
  await view.change('Move Paint the fence', 'In progress');
  p.net.offline = true;
  await view.press('Undo');
  assert.deepEqual(view.said(), ["Could not undo. Can't reach your planner right now. Check your connection, then try again."]);
  assert.equal(p.store.get(task.id).status, 'In progress');

  p.net.offline = false;
  await view.press('Try again');
  assert.equal(p.store.get(task.id).status, task.status);
});

test('Tasks: the Undo message stays for 10 seconds', async (t) => {
  const p = await planner(t);
  p.add('task', { name: 'Paint the fence' });
  const view = await show(t, p, Kanban);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { offerStatusUndo } = await load('../web/src/undo.ts');
  await act(async () => offerStatusUndo({ id: 'x', kind: 'task', title: 'Gate', status: 'Testing' }, 'In progress'));
  await act(async () => t.mock.timers.tick(9999));
  assert.equal(view.buttons('Undo').length, 1);
  await act(async () => t.mock.timers.tick(1));
  assert.equal(view.buttons('Undo').length, 0);
});

test('Roadmap: moving a phase and changing its status both offer Undo', async (t) => {
  const p = await planner(t);
  const spring = p.add('phase', { name: 'Spring' }); const summer = p.add('phase', { name: 'Summer' });
  const view = await show(t, p, Roadmap);
  await view.fire(view.buttons('Move Spring down')[0], 'onClick', {});
  assert.deepEqual(p.phases(), [summer.id, spring.id]);
  assert.deepEqual(view.said(), ['Moved the phase "Spring".']);
  await view.press('Undo');
  assert.deepEqual(p.phases(), [spring.id, summer.id]);

  await view.change('Status of Spring', 'In progress');
  await view.press('Undo');
  assert.equal(p.store.get(spring.id).status, spring.status);
});

test('Structure: dragging a component offers Undo, which puts it back', async (t) => {
  const p = await planner(t);
  const shed: Entity = p.add('part', { name: 'Shed' }); const lamp = p.add('part', { name: 'Lamp' });
  const view = await show(t, p, Structure);
  const row = (name: string) => view.elements().find((n) => props(n)?.draggable && n.all().some((c: any) => c.nodeName === 'A' && c.textContent === name));
  const event = { preventDefault() {}, dataTransfer: { setData() {} } };
  await view.fire(row('Lamp'), 'onDragStart', event);
  await view.fire(row('Shed'), 'onDrop', event);
  assert.equal(p.store.get(lamp.id).data.parent_id, shed.id);
  assert.deepEqual(view.said(), ['Moved "Lamp".']);

  await view.press('Undo');
  assert.equal(p.store.get(lamp.id).data.parent_id, '');
  assert.deepEqual(view.said(), ['Moved "Lamp" back.']);
});
