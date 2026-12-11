// On a feature's page, a task that cannot be added is reported inside the Tasks card, with its name, the reason and what
// to do next, in both the form view and the Read first view.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const { FeatureDetail } = await load('features.tsx');
const { ScopeContext } = await load('scope.tsx');

const feature = { id: 'f1', project_id: 'p1', kind: 'feature', title: 'Dark mode', status: 'Idea', data: { name: 'Dark mode' }, flags: {}, prov: {}, approved: { name: 'Dark mode' }, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' };

async function open(t: TestContext, readFirst: boolean) {
  const answer = (url: string) => {
    if (url.startsWith('/api/experimental')) return { read_first: readFirst };
    if (url === '/api/entities/f1') return { entity: feature, revisions: [], referencedBy: [] };
    return [];
  };
  const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: ['/p/p1/features/f1'] },
    createElement(ScopeContext.Provider, { value: scope }, createElement(Routes, null,
      createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) },
        createElement(Route, { path: '/p/:pid/features/:fid', element: createElement(FeatureDetail) }))))), answer);
  /** Why the planner refuses a new task; empty when it takes it. */
  const planner = { refuse: '' };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (init.method !== 'POST') return new Response(JSON.stringify(answer(url)));
    if (planner.refuse && JSON.parse(String(init.body)).kind === 'task') return new Response(JSON.stringify({ error: planner.refuse }), { status: 400 });
    return new Response(JSON.stringify({ ...feature, id: 't1', kind: 'task' }));
  }) as typeof fetch;
  const wait = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));
  await wait();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const input = () => all().find((n) => n.attributes['aria-label'] === 'New task name');
  return {
    planner, input, props,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    /** The card whose heading is "Tasks". */
    card: (): FakeNode => all().find((n) => n.nodeName === 'H2' && n.textContent === 'Tasks').parentNode,
    async type(text: string) { await act(async () => props(input()).onChange({ target: { value: text } })); },
    async add() { await act(async () => props(all().find((n) => n.nodeName === 'FORM' && n.all().includes(input()))).onSubmit({ preventDefault() {} })); await wait(); },
  };
}

for (const [view, readFirst] of [['form view', false], ['Read first view', true]] as const) {
  // The planner's reasons come with and without a full stop.
  for (const reason of ['The planner is busy. Try again.', '"Feature" points to something that does not exist in this project']) {
    test(`feature page, ${view}: a task that cannot be added is said in the Tasks card (${reason})`, async (t) => {
      const v = await open(t, readFirst);
      await v.type('Pick colours');
      v.planner.refuse = reason;
      await v.add();
      const said = `Could not add the task “Pick colours”. ${reason.replace(/\.?$/, '.')} The name is still in the box, so you can press Add again.`;
      const inCard = v.card().all();
      assert.deepEqual(v.alerts().map((n) => [n.textContent, inCard.includes(n)]), [[said, true]]);
      assert.equal(v.props(v.input()).value, 'Pick colours');
      assert.deepEqual(v.alerts().filter((n) => !inCard.includes(n)), [], 'nothing is said elsewhere on the page');

      v.planner.refuse = '';
      await v.add();
      assert.equal(v.alerts().length, 0);
      assert.equal(v.props(v.input()).value, '');
    });
  }
}
