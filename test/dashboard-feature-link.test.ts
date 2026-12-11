// After adding a first idea, the Dashboard's feature count and "still an idea" count lead to the
// project's Features page, and are finger sized on touch screens.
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
import type { FakeNode } from './fake-page.ts';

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

/** The Dashboard of a project with one idea, and the project's id. */
async function dashboard(t: TestContext): Promise<{ page: FakeNode; pid: string }> {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.create({ kind: 'feature', project_id: project.id, data: { name: 'Water the beds' } });
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project, reload() {} } }), children: [{ path: '/', element: createElement(ProjectDashboard) }] }]);
  const page = await draw(t, createElement(RouterProvider, { router }), (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  return { page, pid: project.id };
}

const link = (page: FakeNode, text: string) => page.all().find((n) => n.nodeName === 'A' && n.textContent === text);

for (const text of ['1 feature', '1 still an idea']) {
  test(`Dashboard: "${text}" leads to the Features page`, async (t) => {
    const { page, pid } = await dashboard(t);
    const a = link(page, text);
    assert.ok(a, `no link reads "${text}"`);
    assert.equal(a.attributes.href, `/p/${pid}/features`);
  });

  test(`Dashboard: "${text}" is at least 44 px tall on touch screens`, async (t) => {
    const { page } = await dashboard(t);
    // .tap-link sets min-height 44px on touch screens only (web/src/styles.css).
    assert.match(link(page, text)!.attributes.class, /\btap-link\b/);
  });
}

test('Dashboard: the touch rule for tap-link is 44 px tall', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.match(coarse, /\.tap-link\s*\{[^}]*min-height:\s*44px/);
});
