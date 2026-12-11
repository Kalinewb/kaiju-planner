// The roadmap's move buttons say which phase they move, in a screen reader and on hover, and are finger sized.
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

type Data = { store: Store; project: { id: string } };

/** Draws the roadmap, of one component or of the whole project, with the planner's real records. */
async function show(t: TestContext, { store, project }: Data, nodeId: string | null) {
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
  /** Each card, top to bottom: its heading and its two arrow buttons. */
  return box.all().filter((n) => n.nodeName === 'H2').map((h) => {
    let card = h;
    while (!card.all().some((n) => n.nodeName === 'BUTTON' && n.textContent === '↑')) card = card.parentNode!;
    const arrows = card.all().filter((n) => n.nodeName === 'BUTTON' && (n.textContent === '↑' || n.textContent === '↓'));
    return { heading: h.textContent, arrows: arrows.map((n) => props(n)) };
  });
}

test('each card’s move buttons name its phase, as a spoken name and as hover text, and have the touch width', async (t) => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  for (const name of ['Foundation', 'Gate work', 'Handover']) store.create({ kind: 'phase', project_id: project.id, data: { name } });
  const cards = await show(t, { store, project }, null);
  assert.deepEqual(cards.map((c) => c.heading), ['1. Foundation', '2. Gate work', '3. Handover']);
  for (const [i, name] of ['Foundation', 'Gate work', 'Handover'].entries()) {
    const labels = [`Move ${name} up`, `Move ${name} down`];
    assert.deepEqual(cards[i].arrows.map((p) => p['aria-label']), labels);
    assert.deepEqual(cards[i].arrows.map((p) => p.title), labels);
    for (const p of cards[i].arrows) {
      const classes = p.className.split(/\s+/);
      assert.ok(classes.includes('pointer-coarse:min-w-11'), p.className);
      assert.ok(!classes.includes('min-w-11'), 'the mouse layout keeps its size');
    }
  }
});

test('a phase with no name is told apart by its card number', async (t) => {
  const phase = (id: string, title: string) => ({ id, kind: 'phase', title, status: 'Planned', data: {} });
  const store = { list: ({ kind }: { kind: string }) => (kind === 'phase' ? [phase('a', ''), phase('b', '  ')] : []), links: () => [] };
  const cards = await show(t, { store, project: { id: 'x' } } as unknown as Data, null);
  assert.deepEqual(cards.flatMap((c) => c.arrows.map((p) => p['aria-label'])), ['Move phase 1 up', 'Move phase 1 down', 'Move phase 2 up', 'Move phase 2 down']);
});
