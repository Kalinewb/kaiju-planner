// The Test checklists page needs the component and feature lists for its choice boxes. If one cannot be read, the boxes
// would be empty and a saved choice would look like "Whole project" or "None": the page says what happened and offers
// "Try again" instead, and shows the saved choice once the lists load. A phase that cannot be moved still says so (K-117).
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { HttpError, Store } from '../server/store.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { QaPage } = await load('../web/src/qa.tsx');
const { Roadmap } = await load('../web/src/planning.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

type Fault = 'offline' | 'refused' | 'working';

/** A planner with one component, one feature and one checklist that points at both, and a screen to draw. */
async function show(t: TestContext, screen: 'qa' | 'roadmap', faults: Record<string, Fault> = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const gate = make('part', { name: 'Gate' });
  const login = make('feature', { name: 'Login', part_id: gate.id });
  make('qa', { name: 'Release check', notes: '', part_id: gate.id, feature_id: login.id, items: '[]' });
  make('phase', { name: 'One', part_id: gate.id }); make('phase', { name: 'Two', part_id: gate.id });
  const net = { faults: { ...faults } as Record<string, Fault>, asked: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const method = init.method ?? 'GET';
    net.asked.push(`${method} ${url}`);
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const kind = new URLSearchParams(query).get('kind') ?? (path === '/api/reorder' ? 'reorder' : '');
    const fault = net.faults[kind];
    if (fault === 'offline') throw new TypeError('offline');
    if (fault === 'refused') return reply({ error: 'The planner could not read this list.' }, 500);
    try {
      if (method === 'POST' && path === '/api/reorder') return reply(store.reorder(JSON.parse(String(init.body)).ids));
      assert.ok(method === 'GET', `${method} ${url}`);
      return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    } catch (e) {
      assert.ok(e instanceof HttpError, String(e));
      return reply({ error: e.message, ...(e.extra as object | undefined) }, e.status);
    }
  }) as typeof fetch;
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  const scope = { nodeId: gate.id, includeInside: false, ids: new Set([gate.id]), base: '', projectBase: '' };
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(screen === 'qa' ? QaPage : Roadmap) })))))));
  await settle();
  const all = (): FakeNode[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  return {
    net, settle,
    text: () => box.textContent,
    alert: () => all().find((n) => n.attributes.role === 'alert')?.textContent,
    select: (id: string) => all().find((n) => n.attributes.id === id),
    /** The text of the option the choice box shows as chosen. */
    chosen: (id: string) => { const s = all().find((n) => n.attributes.id === id); return s && s.options.find((o) => props(o).value === props(s).value)?.textContent; },
    async press(name: string) {
      const b = all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
      assert.ok(b, `no button "${name}" in: ${box.textContent}`);
      await act(async () => { props(b).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
    phases: () => all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent.replace(/^\d+\. /, '')),
    async moveTwoUp() {
      const b = all().find((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === 'Move Two up' && !props(n).disabled);
      assert.ok(b, 'no enabled "Move up" button');
      await act(async () => { props(b).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
  };
}

for (const [list, kind, id] of [['components', 'part', 'qa-comp'], ['features', 'feature', 'qa-feat']] as const) {
  for (const fault of ['offline', 'refused'] as const) {
    test(`QA: ${list} that cannot be read (${fault}) are named, with Try again and no choice shown that is not the saved one`, async (t) => {
      const ui = await show(t, 'qa', { [kind]: fault });
      assert.ok(ui.alert()?.startsWith(`Could not load your ${list}, so the test checklists are not shown. `), String(ui.alert()));
      assert.ok(ui.alert()?.includes(fault === 'offline' ? 'Check your connection' : 'The planner could not read this list.'), String(ui.alert()));
      assert.ok(ui.alert()?.includes('Try again'));
      assert.equal(ui.select(id), undefined, 'a choice box with nothing to choose from was shown');
      assert.ok(!ui.text().includes('Whole project'), 'the list shows a choice that was not saved');
      assert.ok(!ui.text().includes('The whole project'), 'the list shows a choice that was not saved');

      // Trying again while it is still down says so again; once it is up, the saved choices are shown.
      await ui.press('Try again');
      assert.ok(ui.alert()?.startsWith('Could not load your '));
      ui.net.faults[kind] = 'working';
      await ui.press('Try again');
      assert.equal(ui.alert(), undefined);
      assert.equal(ui.chosen('qa-comp'), 'Gate');
      assert.equal(ui.chosen('qa-feat'), 'Login');
    });
  }
}

test('QA: both lists unreadable are named together; a retry that brings only one back still names the other', async (t) => {
  const ui = await show(t, 'qa', { part: 'offline', feature: 'offline' });
  assert.ok(ui.alert()?.startsWith('Could not load your components and features, so the test checklists are not shown. '), String(ui.alert()));
  ui.net.faults.part = 'working';
  await ui.press('Try again');
  assert.ok(ui.alert()?.startsWith('Could not load your features, so the test checklists are not shown. '), String(ui.alert()));
  ui.net.faults.feature = 'working';
  await ui.press('Try again');
  assert.equal(ui.alert(), undefined);
  assert.equal(ui.chosen('qa-comp'), 'Gate');
});

test('QA: with both lists readable nothing changes: the saved choices are shown and no message', async (t) => {
  const ui = await show(t, 'qa');
  assert.equal(ui.alert(), undefined);
  assert.equal(ui.chosen('qa-comp'), 'Gate');
  assert.equal(ui.chosen('qa-feat'), 'Login');
});

test('Roadmap: a phase that cannot be moved still says what happened and what to do, and the list is read again', async (t) => {
  const ui = await show(t, 'roadmap');
  assert.deepEqual(ui.phases(), ['One', 'Two']);
  ui.net.faults.reorder = 'offline';
  await ui.moveTwoUp();
  assert.equal(ui.alert(), 'Could not move the phase "Two". Check your connection and try again.');
  const sent = ui.net.asked.indexOf('POST /api/reorder');
  assert.ok(sent >= 0 && ui.net.asked.slice(sent + 1).some((a) => a.startsWith('GET /api/entities?') && a.includes('kind=phase')), 'the list was not read again');
  assert.deepEqual(ui.phases(), ['One', 'Two']);
});
