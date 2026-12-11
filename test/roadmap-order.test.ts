// Moving a phase on a component's roadmap swaps it with the neighbour shown there. Every other phase keeps its
// place in the whole project's order.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Roadmap } = await import(planningFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);

const START = ['Foundation', 'Gate work', 'Shed work', 'Paperwork', 'Gate polish', 'Handover'];

/** A project with a Gate and a Shed. Between Gate's two phases sit a Shed phase and a project-wide phase Gate's page hides. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const gate = make('part', { name: 'Gate' }), shed = make('part', { name: 'Shed' });
  const owner: Record<string, string> = { 'Gate work': gate.id, 'Shed work': shed.id, 'Gate polish': gate.id };
  for (const name of START) make('phase', { name, part_id: owner[name] ?? '' });
  const order = () => store.list({ project_id: project.id, kind: 'phase' }).map((p) => p.title);
  return { store, project, gate, order };
}

/** Draws the roadmap, of one component or of the whole project, with the planner's real records. */
async function show(t: TestContext, { store, project }: ReturnType<typeof setup>, nodeId: string | null) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (init.method && init.method !== 'GET') {
      assert.equal(`${init.method} ${path}`, 'POST /api/reorder');
      store.reorder(JSON.parse(String(init.body)).ids);
      return reply({ ok: true });
    }
    if (path.endsWith('/links')) return reply(store.links(project.id));
    const asked = Object.fromEntries(new URLSearchParams(query));
    return reply(store.list({ project_id: asked.project, kind: asked.kind }));
  }) as typeof fetch;
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); });
  const base = `/p/${project.id}`;
  const scope = { nodeId, includeInside: false, ids: nodeId ? new Set([nodeId]) : null, base: nodeId ? `${base}/c/${nodeId}` : base, projectBase: base };
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Roadmap) })))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  return {
    /** The phase headings, top to bottom. */
    shown: () => box.all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent),
    /** Presses “Move up” or “Move down” on the card in this place (0 = top). */
    async move(label: 'Move up' | 'Move down', place: number) {
      const button = box.all().filter((n) => n.nodeName === 'BUTTON' && new RegExp(`^Move .+ ${label.slice(5)}$`).test(n.attributes['aria-label'] ?? ''))[place];
      assert.ok(button, `no “${label}” on card ${place}`);
      assert.ok(!props(button).disabled, `“${label}” on card ${place} is off`);
      await act(async () => { await props(button).onClick({}); });
      await settle();
    },
  };
}

for (const [label, place] of [['Move up', 1], ['Move down', 0]] as const) {
  test(`component roadmap: “${label}” exchanges only the two chosen phases in the project's order`, async (t) => {
    const data = setup();
    const view = await show(t, data, data.gate.id);
    assert.deepEqual(view.shown(), ['1. Gate work', '2. Gate polish']);
    await view.move(label, place);
    assert.deepEqual(data.order(), ['Foundation', 'Gate polish', 'Shed work', 'Paperwork', 'Gate work', 'Handover']);
    assert.deepEqual(view.shown(), ['1. Gate polish', '2. Gate work']);
    // Moving it back restores the order the project had.
    await view.move(label, place);
    assert.deepEqual(data.order(), START);
    assert.deepEqual(view.shown(), ['1. Gate work', '2. Gate polish']);
  });
}

test('whole-project roadmap: moving a phase swaps it with the one next to it', async (t) => {
  const data = setup();
  const view = await show(t, data, null);
  await view.move('Move up', 2);
  assert.deepEqual(data.order(), ['Foundation', 'Shed work', 'Gate work', 'Paperwork', 'Gate polish', 'Handover']);
  await view.move('Move down', 4);
  assert.deepEqual(data.order(), ['Foundation', 'Shed work', 'Gate work', 'Paperwork', 'Handover', 'Gate polish']);
  assert.deepEqual(view.shown(), data.order().map((name, i) => `${i + 1}. ${name}`));
});
