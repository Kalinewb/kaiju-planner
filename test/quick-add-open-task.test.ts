// "Open" on the "Added task" message opens the task just added on the Tasks board, from the one-line Quick add on a page
// or a component page and from the Quick add window. Each is drawn beside the Tasks board it leads to.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode, draw } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// What the side panel (Drawer) and the messages ask of the page they sit in.
Object.assign(FakeNode.prototype, {
  querySelectorAll() { return []; },
  contains(n: unknown) { return n === this || (this as unknown as FakeNode).all().includes(n as FakeNode); },
  scrollIntoView() {},
});

const load = (file: string) => import(`../web/src/${file}`);
const { QuickAdd, QuickAddDialog } = await load('quickadd.tsx');
const { Kanban } = await load('planning.tsx');
const { ScopeContext } = await load('scope.tsx');
const { ToastHost, dismiss } = await load('toast.tsx');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** A project with one component, shown at `path`. `screen` is the Quick add under test. */
async function open(t: TestContext, screen: (partId: string) => ReactElement, path: (base: string, partId: string) => string) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const pond = store.create({ kind: 'part', project_id: project.id, data: { name: 'Pond' } });
  // An older task, so that opening "a" task is not enough.
  store.create({ kind: 'task', project_id: project.id, data: { name: 'Old leak', part_id: pond.id } });
  const base = `/p/${project.id}`;
  /** What the server would answer. */
  function read(url: string) {
    const [where, query = ''] = url.split('?');
    const q = Object.fromEntries(new URLSearchParams(query));
    if (where === '/api/entities') return store.list({ project_id: q.project, kind: q.kind });
    return where.endsWith('/links') || where.endsWith('/comments') ? [] : null;
  }
  const places: string[] = [];
  function Where() { const l = useLocation(); places.push(l.pathname + l.search); return null; }
  const scoped = (nodeId: string | null, element: ReactElement) => createElement(ScopeContext.Provider,
    { value: { nodeId, includeInside: false, ids: nodeId ? new Set([nodeId]) : null, base: nodeId ? `${base}/n/${nodeId}` : base, projectBase: base } }, element);
  const added = screen(pond.id);
  const tree = createElement(MemoryRouter, { initialEntries: [path(base, pond.id)] },
    createElement(ToastHost), createElement(Where),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
      createElement(Route, { path: '/p/:pid/progress', element: scoped(null, added) }),
      createElement(Route, { path: '/p/:pid/n/:nid', element: scoped(pond.id, added) }),
      createElement(Route, { path: '/p/:pid/tasks', element: scoped(null, createElement(Kanban)) }),
      createElement(Route, { path: '/p/:pid/n/:nid/tasks', element: scoped(pond.id, createElement(Kanban)) }),
      createElement(Route, { path: '*', element: null }))));
  const box = await draw(t, tree, read);
  // The same reads, and writes go to the store too.
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => new Response(JSON.stringify(init.method === 'POST' ? store.create(JSON.parse(String(init.body))) : read(url)))) as typeof fetch;
  t.after(() => { for (let i = 1; i < 20; i++) dismiss(i); });
  const settle = screenSettler(box);
  await settle();
  const all = (): any[] => box.all();
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  return {
    base, pond, places, store, all, button, settle,
    /** The name of the side panel that is open. */
    panels: (): string[] => all().filter((n) => n.attributes.role === 'dialog').map((n) => n.attributes['aria-label']),
    async add(kind: string, title: string) {
      const choice = all().find((n) => n.attributes.role === 'radio' && n.textContent === kind);
      if (choice) await act(async () => { props(choice).onClick(); });
      const input = all().find((n) => n.nodeName === 'INPUT' && (n.attributes['aria-label'] === `New ${kind.toLowerCase()} title` || n.attributes['aria-label'] === 'Title'));
      await act(async () => { props(input).onChange({ target: { value: title } }); });
      await act(async () => { props(all().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }); });
      await settle();
    },
    async pressOpen() {
      assert.ok(button('Open'), 'the message has an Open button');
      await act(async () => { props(button('Open')).onClick({}); });
      await settle();
    },
    idOf: (title: string) => store.list({ project_id: project.id, kind: 'task' }).find((e) => e.title === title)!.id,
  };
}

const inPage = () => createElement(QuickAdd);
const dialog = () => createElement(QuickAddDialog, { open: true, onClose: () => {} });
const progress = (base: string) => `${base}/progress`;
const component = (base: string, partId: string) => `${base}/n/${partId}`;

// The board takes ?item= off the address once the task is open, so the place is looked for in every place visited.
test('quick add on a page: Open opens the task just added', async (t) => {
  const v = await open(t, inPage, progress);
  await v.add('Task', 'Fix the pump');
  await v.pressOpen();
  assert.ok(v.places.includes(`${v.base}/tasks?item=${v.idOf('Fix the pump')}`), v.places.join(' '));
  assert.deepEqual(v.panels(), ['Fix the pump']);
});

test('quick add on a component page: Open opens the task there, in that component', async (t) => {
  const v = await open(t, (partId) => createElement(QuickAdd, { partId }), component);
  await v.add('Task', 'Fix the pump');
  await v.pressOpen();
  assert.ok(v.places.includes(`${v.base}/n/${v.pond.id}/tasks?item=${v.idOf('Fix the pump')}`), v.places.join(' '));
  assert.deepEqual(v.panels(), ['Fix the pump']);
});

test('quick add on the Tasks board itself: Open opens the task without leaving it', async (t) => {
  const v = await open(t, inPage, (base) => `${base}/tasks`);
  await v.add('Task', 'Fix the pump');
  assert.deepEqual(v.panels(), []);
  await v.pressOpen();
  assert.deepEqual(v.panels(), ['Fix the pump']);
});

test('quick add window: Open opens the task just added on the project Tasks board, also from a component', async (t) => {
  for (const from of [progress, component]) {
    await t.test(from === progress ? 'from a project page' : 'from a component page', async (t) => {
      const v = await open(t, dialog, from);
      await v.add('Task', 'Fix the pump');
      await v.pressOpen();
      assert.ok(v.places.includes(`${v.base}/tasks?item=${v.idOf('Fix the pump')}`), v.places.join(' '));
      assert.ok(v.panels().includes('Fix the pump'), v.panels().join(', '));
    });
  }
});
