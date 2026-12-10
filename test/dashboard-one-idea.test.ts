// The Dashboard's summary line says "1 still an idea" for one idea, and "2 still ideas" for two.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ProjectDashboard } = await load('../web/src/pages-projects.tsx');

/** The text of the Dashboard of a project with this many features, all still ideas. */
async function dashboard(t: TestContext, ideas: number): Promise<string> {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  for (let i = 0; i < ideas; i++) store.create({ kind: 'feature', project_id: project.id, data: { name: `Idea ${i}` } });
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project, reload() {} } }), children: [{ path: '/', element: createElement(ProjectDashboard) }] }]);
  const page = await draw(t, createElement(RouterProvider, { router }), (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  return page.textContent;
}

test('Dashboard: one idea reads "1 still an idea"', async (t) => {
  const text = await dashboard(t, 1);
  assert.ok(text.includes('approved or planned, 1 still an idea) · '), text);
});

test('Dashboard: two ideas read "2 still ideas"', async (t) => {
  const text = await dashboard(t, 2);
  assert.ok(text.includes('approved or planned, 2 still ideas) · '), text);
});
