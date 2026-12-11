// Build order in the web app (experimental): the numbered Next group on Progress with Move up/down and Undo, and the
// same numbers on the Features list. The pages are drawn by React into just enough of a page, over a real server.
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
import { buildNumbers, moveInBuildOrder } from '../web/src/places.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

let focused: any = null;
Object.assign(FakeNode.prototype, { focus(this: FakeNode) { focused = this; }, scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, scrollTo() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { ProgressPage } = await load('../web/src/progress-page.tsx');
const { FeaturesPage } = await load('../web/src/features.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

/** A real, logged-in server with one project, which the web app's requests go to. `net.offline` drops changes. */
async function planner(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { offline: false, orders: [] as string[][], read: [] as string[] };
  const send = (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') === 'GET') net.read.push(url);
    else {
      if (net.offline) throw new TypeError('fetch failed');
      if (url === '/api/reorder') net.orders.push(JSON.parse(init.body as string).ids);
    }
    return send(url, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  /** A feature that is an idea, or approved, or approved and then planned. */
  const add = (name: string, status: 'Idea' | 'Approved' | 'Planned' = 'Approved') => {
    const f = store.create({ kind: 'feature', project_id: project.id, data: { name } });
    if (status !== 'Idea') store.approve(f.id);
    if (status === 'Planned') store.setStatus(f.id, 'Planned');
    return f.id;
  };
  const list = (): Entity[] => store.list({ project_id: project.id, kind: 'feature' });
  const ids = () => list().map((f) => f.id);
  return { store, net, project, add, list, ids, send };
}
type Planner = Awaited<ReturnType<typeof planner>>;

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws one page of the project, with Build order on or off, and the corner messages. */
async function show(t: TestContext, { project }: Planner, page: unknown, on = true) {
  const { createRoot } = await import('react-dom/client');
  const context = { project, reload() {}, error: null, expState: { four_places: true, build_order: on } };
  const base = `/p/${project.id}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const frame = () => createElement(ScopeContext.Provider, { value: scope }, createElement(ToastHost), createElement(Outlet, { context }));
  const router = createMemoryRouter([{ element: createElement(frame), children: [{ path: '/', element: createElement(page as any) }] }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  focused = null;
  t.after(async () => { await act(async () => { for (let i = 1; i < 100; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  const buttons = (name: string) => elements().filter((n) => n.nodeName === 'BUTTON' && (props(n)['aria-label'] ?? n.textContent) === name);
  return {
    elements, buttons,
    text: (): string => box.textContent,
    /** The Move buttons on screen, by their labels. */
    moves: (): string[] => elements().filter((n) => n.nodeName === 'BUTTON' && props(n)['aria-label']?.startsWith('Move ')).map((n) => props(n)['aria-label']),
    /** The numbered rows, as "1. Title". */
    rows: (): string[] => elements().filter((n) => n.nodeName === 'OL').flatMap((ol) => ol.childNodes).map((li: any) => `${li.childNodes[0].textContent} ${li.all().find((n: any) => n.nodeName === 'A').textContent}`),
    headings: (): string[] => elements().filter((n) => n.nodeName === 'H2').map((n) => n.textContent),
    alerts: (): string[] => elements().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
    /** The corner messages, without the words on their buttons. */
    said: () => elements().filter((n) => n.attributes.class?.includes('enter-toast')).map((n) => n.childNodes[0].textContent as string),
    press: async (name: string) => { const [b] = buttons(name); assert.ok(b, `no button "${name}" on screen: ${box.textContent}`); await act(async () => { await props(b).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
  };
}

const row = (id: string, status: string) => ({ id, status }) as Entity;

test('build numbers: only Approved and Planned features are numbered, in list order', () => {
  const numbers = buildNumbers([row('a', 'Idea'), row('b', 'Planned'), row('c', 'In development'), row('d', 'Approved'), row('e', 'Completed')]);
  assert.deepEqual([...numbers], [['b', 1], ['d', 2]]);
});

test('move in build order: up, down, both edges, an unknown id, and an id that is not in Next', () => {
  const all = ['a', 'idea', 'b', 'c'], next = ['a', 'b', 'c'];
  assert.deepEqual(moveInBuildOrder(all, next, 'b', -1), ['b', 'idea', 'a', 'c'], 'up: the idea keeps its index');
  assert.deepEqual(moveInBuildOrder(all, next, 'b', 1), ['a', 'idea', 'c', 'b'], 'down');
  assert.deepEqual(moveInBuildOrder(all, next, 'a', -1), all, 'first row');
  assert.deepEqual(moveInBuildOrder(all, next, 'c', 1), all, 'last row');
  assert.deepEqual(moveInBuildOrder(all, next, 'nobody', 1), all);
  assert.deepEqual(moveInBuildOrder(all, next, 'idea', 1), all);
  assert.deepEqual(all, ['a', 'idea', 'b', 'c'], 'the list given is not changed');
});

test('build order over HTTP: reordering with the helper changes the order, and an idea keeps its place', async (t) => {
  const p = await planner(t);
  const a = p.add('A'), idea = p.add('Idea', 'Idea'), b = p.add('B', 'Planned');
  const ids = moveInBuildOrder(p.ids(), [a, b], a, 1);
  const r = await p.send('/api/reorder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
  assert.equal(r.status, 200);
  const snapshot = await (await p.send(`/api/entities?project=${p.project.id}&kind=feature`)).json() as Entity[];
  assert.deepEqual(snapshot.map((f) => f.id), [b, idea, a]);
});

test('Progress with build order on: numbered rows with labelled Move buttons, and no Priority', async (t) => {
  const p = await planner(t);
  p.add('A'); p.add('Idea', 'Idea'); p.add('B'); p.add('C', 'Planned');
  const view = await show(t, p, ProgressPage);
  assert.ok(view.headings().includes('Next, in the order to build them (3)'), view.headings().join(' | '));
  assert.deepEqual(view.rows(), ['1. A', '2. B', '3. C']);
  assert.deepEqual(view.moves(), ['Move “A” down', 'Move “B” up', 'Move “B” down', 'Move “C” up']);
  for (const name of view.moves()) assert.match(view.buttons(name)[0].attributes.class, /\bmin-h-11\b/);
  assert.doesNotMatch(view.text(), /Priority/);
});

test('Progress: Move down changes the list, saves every id, keeps the keyboard and offers Undo', async (t) => {
  const p = await planner(t);
  const a = p.add('A'), idea = p.add('Idea', 'Idea'), b = p.add('B'), c = p.add('C', 'Planned');
  const view = await show(t, p, ProgressPage);

  await view.press('Move “A” down');
  assert.deepEqual(p.net.orders, [[b, idea, a, c]]);
  assert.deepEqual(view.rows(), ['1. B', '2. A', '3. C']);
  assert.deepEqual(view.said(), ['Moved “A”.']);
  assert.equal(focused, view.buttons('Move “A” down')[0]);

  await view.press('Undo');
  assert.deepEqual(p.net.orders[1], [a, idea, b, c]);
  assert.deepEqual(p.ids(), [a, idea, b, c]);
  assert.deepEqual(view.rows(), ['1. A', '2. B', '3. C']);
});

test('Progress: when the button pressed is gone at the end of the list, the keyboard goes to the other one', async (t) => {
  const p = await planner(t);
  p.add('A'); p.add('B');
  const view = await show(t, p, ProgressPage);
  await view.press('Move “A” down');
  assert.equal(view.buttons('Move “A” down').length, 0);
  assert.equal(focused, view.buttons('Move “A” up')[0]);
  await view.press('Move “A” up');
  assert.equal(focused, view.buttons('Move “A” down')[0]);
});

test('Progress: a move that cannot be saved says so, reads the list again and offers no Undo', async (t) => {
  const p = await planner(t);
  const a = p.add('A'), b = p.add('B');
  const view = await show(t, p, ProgressPage);
  p.net.offline = true;
  p.net.read.length = 0;
  await view.press('Move “A” down');
  assert.deepEqual(view.alerts(), ['Could not move “A”. Check your connection, then try again.']);
  assert.ok(p.net.read.some((url) => url.includes('kind=feature')), 'the list is read again');
  assert.deepEqual(view.rows(), ['1. A', '2. B']);
  assert.deepEqual(p.ids(), [a, b]);
  assert.deepEqual(view.said(), []);
  assert.equal(view.buttons('Undo').length, 0);
});

test('Progress: a row moved below the first 20 stays on screen, and the whole list is saved', async (t) => {
  const p = await planner(t);
  const all = Array.from({ length: 22 }, (_, i) => p.add(`F${i + 1}`));
  const view = await show(t, p, ProgressPage);
  assert.equal(view.rows().length, 20);
  assert.equal(view.buttons('Show all 22').length, 1);
  await view.press('Move “F20” down');
  assert.equal(p.net.orders[0].length, 22);
  assert.deepEqual(p.net.orders[0].slice(19), [all[20], all[19], all[21]]);
  assert.equal(view.rows()[20], '21. F20');
  assert.equal(focused, view.buttons('Move “F20” down')[0]);
});

test('Features list: the same numbers as Progress', async (t) => {
  const p = await planner(t);
  p.add('Apple'); p.add('Idea', 'Idea'); p.add('Banana', 'Planned');
  const view = await show(t, p, FeaturesPage);
  assert.match(view.text(), /Apple[^·]*· Build order: 1 · Priority: Not set/);
  assert.match(view.text(), /Banana[^·]*· Build order: 2 · Priority: Not set/);
  assert.equal(view.text().match(/Build order/g)!.length, 2, 'an idea has no number');
});

test('build order off: Progress and the Features list are as before', async (t) => {
  const p = await planner(t);
  p.add('A'); p.add('B');
  const progress = await show(t, p, ProgressPage, false);
  assert.ok(progress.headings().includes('Next (2)'), progress.headings().join(' | '));
  assert.deepEqual(progress.moves(), []);
  assert.deepEqual(progress.rows(), []);
  const features = await show(t, p, FeaturesPage, false);
  assert.doesNotMatch(features.text(), /Build order/);
});
