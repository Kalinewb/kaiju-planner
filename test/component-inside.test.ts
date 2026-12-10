// A component page's "Also show what is inside" box, and Delete in its Inside list. The real screens are drawn by
// React into just enough of a page and talk to a real server holding its records in memory.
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

/** A server with a Gate holding a Lock (each with its own feature, task and issue) and a Hinge nothing uses. */
async function setUp(t: TestContext) {
  kept.clear();
  kept.set('kaiju-more-tabs', '1'); // so that the Tasks tab and its count are on screen
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: 'part' | 'feature' | 'task' | 'issue', data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const gate = make('part', { name: 'Gate' });
  const lock = make('part', { name: 'Lock', parent_id: gate.id });
  const hinge = make('part', { name: 'Hinge', parent_id: gate.id });
  const swing = make('feature', { name: 'Swing open', part_id: gate.id });
  const turn = make('feature', { name: 'Turn the key', part_id: lock.id });
  store.db.prepare("UPDATE entities SET status = 'Completed', approved = 1 WHERE id = ?").run(turn.id);
  make('task', { name: 'Oil the gate', feature_id: swing.id });
  make('task', { name: 'Cut a key', feature_id: turn.id });
  make('issue', { name: 'Gate sticks', part_id: gate.id });
  make('issue', { name: 'Key is stiff', part_id: lock.id });

  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => { sent.push(`${init.method ?? 'GET'} ${url}`); return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const shell = createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null, expState: undefined } }), createElement(ToastHost));

  /** Draws the Gate's page, as opening it in the browser does. */
  async function draw() {
    const router = createMemoryRouter([{ element: shell, children: [{ path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }] }] }], { initialEntries: [`${base}/n/${gate.id}`] });
    const box: FakeNode = doc.createElement('div');
    const root = createRoot(box as unknown as Element);
    let open = true;
    const close = async () => { if (open) { open = false; await act(async () => root.unmount()); } };
    // Messages outlive a page, so close them too.
    t.after(async () => { await act(async () => { for (let id = 1; id <= 20; id++) dismiss(id); }); await close(); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    await until(() => box.all().find((n) => n.nodeName === 'H2' && n.textContent === 'Inside Gate'), 'the page');
    return { box, close };
  }
  return { store, sent, draw, gate, lock, hinge, swing, turn };
}

/** What the page shows about the component: tab counts, the four figures and the feature list. */
function shown(box: FakeNode) {
  const tabs = box.all().find((n) => n.nodeName === 'NAV' && n.attributes['aria-label'] === 'Pages in this component')!;
  const count = (name: string) => tabs.all().find((n) => n.nodeName === 'A' && n.childNodes[0]?.textContent === name)?.childNodes.slice(1).map((n) => n.textContent).join('');
  const figures = box.all().find((n) => n.attributes.class?.includes('grid-cols-2'))!.childNodes.map((card) => card.childNodes.map((n) => n.textContent).join(' '));
  const heading = box.all().find((n) => n.nodeName === 'H2' && n.textContent.startsWith('Features '))!;
  const features = heading.parentNode!.parentNode!.all().filter((n) => n.nodeName === 'LI').map((li) => li.childNodes[0].textContent);
  return { tabs: { features: count('Features'), issues: count('Issues'), tasks: count('Tasks') }, figures, heading: heading.textContent, features: features.sort() };
}

const OWN = { tabs: { features: '1', issues: '1', tasks: '1' }, figures: ['1 Features', '0 Completed', '1 Open tasks', '0% Progress'], heading: 'Features in here', features: ['Swing open'] };
const ALL = { tabs: { features: '2', issues: '2', tasks: '2' }, figures: ['2 Features', '1 Completed', '2 Open tasks', '50% Progress'], heading: 'Features in here and inside it', features: ['Swing open', 'Turn the key'] };

const insideBox = (box: FakeNode) => box.all().find((n) => n.nodeName === 'LABEL' && n.textContent.includes('Also show what is in the components inside this one'))!.all().find((n) => n.nodeName === 'INPUT')!;
const tick = (box: FakeNode, checked: boolean) => act(async () => props(insideBox(box)).onChange({ target: { checked } }));
/** Waits for the page to read as expected, then says exactly how it differs if it never does. */
async function reads(box: FakeNode, expected: typeof OWN) {
  await until(() => JSON.stringify(shown(box)) === JSON.stringify(expected), 'the expected page').catch(() => assert.deepEqual(shown(box), expected));
}

test('the box adds what is inside to the page, is remembered, and can be unticked again', async (t) => {
  const { draw } = await setUp(t);
  const first = await draw();
  await reads(first.box, OWN);
  assert.equal(props(insideBox(first.box)).checked, false);

  await tick(first.box, true);
  await reads(first.box, ALL);
  assert.equal(kept.get('kaiju-include-inside'), '1');
  await first.close();

  const again = await draw();
  assert.equal(props(insideBox(again.box)).checked, true);
  await reads(again.box, ALL);

  await tick(again.box, false);
  await reads(again.box, OWN);
  assert.equal(kept.get('kaiju-include-inside'), '0');
});

const dialog = (box: FakeNode) => box.all().find((n) => n.attributes.role === 'dialog');
const inList = (box: FakeNode, name: string) => box.all().find((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === `Delete ${name}`);
const deletes = (sent: string[]) => sent.filter((s) => s.startsWith('DELETE '));
const inTrash = (store: Store, id: string) => !!store.db.prepare('SELECT 1 FROM trash WHERE entity_id = ? AND restored_at IS NULL').get(id);
const exists = (store: Store, id: string) => !!store.db.prepare('SELECT 1 FROM entities WHERE id = ?').get(id);

/** Presses Delete beside a component in the Inside list and returns the question. */
async function ask(box: FakeNode, name: string) {
  await press(await until(() => inList(box, name), `Delete beside ${name}`));
  return until(() => dialog(box), 'the question');
}
const undo = async (box: FakeNode) => press(await until(() => button(box, 'Undo'), 'Undo'));

test('Delete in the Inside list asks first, and Cancel sends nothing', async (t) => {
  const { store, sent, draw, hinge } = await setUp(t);
  const { box } = await draw();
  const question = await ask(box, 'Hinge');
  assert.equal(question.attributes['aria-label'], 'Delete "Hinge"?');
  await press(button(question, 'Cancel')!);
  assert.equal(dialog(box), undefined);
  assert.deepEqual(deletes(sent), []);
  assert.ok(exists(store, hinge.id));
});

test('confirming moves the component to the Trash, and Undo brings it back', async (t) => {
  const { store, draw, gate, hinge } = await setUp(t);
  const { box } = await draw();
  await press(button(await ask(box, 'Hinge'), 'Delete')!);
  await until(() => !inList(box, 'Hinge') && !dialog(box), 'Hinge leaving the list');
  assert.ok(!exists(store, hinge.id));
  assert.ok(inTrash(store, hinge.id));

  await undo(box);
  await until(() => inList(box, 'Hinge'), 'Hinge back in the list');
  assert.equal(store.get(hinge.id).data.parent_id, gate.id);
  assert.ok(!inTrash(store, hinge.id));
});

test('a component that records use lists them and offers Delete anyway, which can also be undone', async (t) => {
  const { store, draw, lock, turn } = await setUp(t);
  const { box } = await draw();
  await press(button(await ask(box, 'Lock'), 'Delete')!);
  const anyway = await until(() => { const d = dialog(box); return d && button(d, 'Delete anyway') && d; }, 'Delete anyway');
  assert.deepEqual(anyway.all().filter((n) => n.nodeName === 'LI').map((n) => n.textContent).sort(), ['Key is stiff (Which component?)', 'Turn the key (Component it belongs to)']);
  assert.ok(exists(store, lock.id), 'nothing is deleted before the second answer');

  await press(button(anyway, 'Delete anyway')!);
  await until(() => !inList(box, 'Lock') && !dialog(box), 'Lock leaving the list');
  assert.ok(inTrash(store, lock.id));
  assert.ok(exists(store, turn.id), 'the record that used it stays');

  await undo(box);
  await until(() => inList(box, 'Lock'), 'Lock back in the list');
  assert.equal(store.get(turn.id).data.part_id, lock.id);
});
