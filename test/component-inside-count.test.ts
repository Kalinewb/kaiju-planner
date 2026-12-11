// A component page whose features are all in the components inside it: it says so, and points to the "Also show what is
// in the components inside this one" box. The real screens are drawn by React into just enough of a page and talk to a
// real server holding its records in memory.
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
const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); } } });

const { NodeLayout, NodeOverview } = await import('../web/src/structure.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');
const { ToastHost, dismiss } = await import('../web/src/toast.tsx');
const { createRoot } = await import('react-dom/client');

/** Waits until `ready` gives something back, so that nothing here depends on how fast the machine is. */
async function until<T>(ready: () => T | undefined | null | false, what: string): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const got = ready();
    if (got) return got;
    assert.ok(Date.now() < end, `never appeared: ${what}`);
    await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  }
}

const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const button = (within: FakeNode, text: string) => within.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === text);
const press = (n: FakeNode) => act(async () => { await props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });

/** A server with a Gate (no feature of its own) holding a Lock and a Hinge, and a Shed with a feature of its own and a Door inside it. */
async function setUp(t: TestContext) {
  kept.clear();
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: 'part' | 'feature', data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const gate = make('part', { name: 'Gate' });
  const lock = make('part', { name: 'Lock', parent_id: gate.id });
  const hinge = make('part', { name: 'Hinge', parent_id: gate.id });
  const shed = make('part', { name: 'Shed' });
  const door = make('part', { name: 'Door', parent_id: shed.id });
  const turn = make('feature', { name: 'Turn the key', part_id: lock.id });
  const rejected = make('feature', { name: 'Never built', part_id: hinge.id });
  store.db.prepare("UPDATE entities SET status = 'Rejected' WHERE id = ?").run(rejected.id);
  make('feature', { name: 'Keep tools dry', part_id: shed.id });
  make('feature', { name: 'Open wide', part_id: door.id });

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const shell = createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null, expState: undefined } }), createElement(ToastHost));

  /** Draws a component's page, as opening it in the browser does. */
  async function draw(part: { id: string; title: string }) {
    const router = createMemoryRouter([{ element: shell, children: [{ path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }] }] }], { initialEntries: [`${base}/n/${part.id}`] });
    const box: FakeNode = doc.createElement('div');
    const root = createRoot(box as unknown as Element);
    t.after(async () => { await act(async () => { for (let id = 1; id <= 20; id++) dismiss(id); }); await act(async () => root.unmount()); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    await until(() => box.all().find((n) => n.nodeName === 'H2' && n.textContent === `Inside ${part.title}`), 'the page');
    return box;
  }
  return { store, draw, gate, lock, hinge, shed, door, turn, make };
}

const figures = (box: FakeNode) => box.all().find((n) => n.attributes.class?.includes('grid-cols-2'))!.childNodes.map((card) => card.childNodes.map((n) => n.textContent).join(' '));
const note = (box: FakeNode) => box.all().filter((n) => n.nodeName === 'P' && n.textContent.includes('no features of its own')).map((n) => n.textContent);
const insideLabel = (box: FakeNode) => box.all().find((n) => n.nodeName === 'LABEL' && n.textContent.includes('Also show what is in the components inside this one'));
const insideBox = (box: FakeNode) => insideLabel(box)!.all().find((n) => n.nodeName === 'INPUT')!;
const tick = (box: FakeNode, checked: boolean) => act(async () => props(insideBox(box)).onChange({ target: { checked } }));

const BOX = '"Also show what is in the components inside this one"';

test('a component with features only in what is inside says how many, and points to the box', async (t) => {
  const { draw, gate } = await setUp(t);
  const box = await draw(gate);
  assert.equal(figures(box)[0], '0 Features', 'the figure itself still counts only the component');
  // The Rejected feature in the Hinge is not counted, so there is one.
  assert.deepEqual(note(box), [`Gate has no features of its own. 1 feature is in the components inside it. To see it, tick ${BOX} at the top of the page.`]);
  assert.ok(insideLabel(box), 'the box the note points to is on the page');
});

test('the note says "are" for several, and leaves out Rejected features', async (t) => {
  const { draw, gate, hinge, make } = await setUp(t);
  make('feature', { name: 'Latch', part_id: hinge.id });
  const box = await draw(gate);
  assert.deepEqual(note(box), [`Gate has no features of its own. 2 features are in the components inside it. To see them, tick ${BOX} at the top of the page.`]);
});

test('ticking the box shows the features and drops the note, and unticking brings it back', async (t) => {
  const { draw, gate } = await setUp(t);
  const box = await draw(gate);
  await tick(box, true);
  await until(() => figures(box)[0] === '1 Features', 'the count with what is inside');
  assert.deepEqual(note(box), []);
  await tick(box, false);
  await until(() => figures(box)[0] === '0 Features', 'the count without what is inside');
  assert.equal(note(box).length, 1);
});

test('no note when the component has features of its own, or nothing inside it has any', async (t) => {
  const { draw, shed, hinge, make } = await setUp(t);
  make('part', { name: 'Pin', parent_id: hinge.id });
  const own = await draw(shed);
  assert.equal(figures(own)[0], '1 Features');
  assert.deepEqual(note(own), [], 'its own feature is shown, so nothing seems lost');
  const empty = await draw(hinge);
  assert.equal(figures(empty)[0], '0 Features');
  assert.deepEqual(note(empty), [], 'the Pin inside it has no features either');
});
