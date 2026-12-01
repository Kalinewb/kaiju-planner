// A screen has one top-level heading. Inside a component that is the component's name, so the page shown on
// each of its tabs (Features, Issues, Design, QA, Roadmap, Tasks, and so on) shows its own title one level
// down. The same pages on their own keep their top-level heading. Every screen talks to a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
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

// What these screens need of a page beyond the shared fake one.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { NodeLayout, NodeOverview } = await load('../web/src/structure.tsx');
const { FeaturesPage, FeatureDetail, FeatureWizard } = await load('../web/src/features.tsx');
const { IssuesPage } = await load('../web/src/issues.tsx');
const { QaPage } = await load('../web/src/qa.tsx');
const { DesignTab } = await load('../web/src/design-tab.tsx');
const { Kanban, Roadmap } = await load('../web/src/planning.tsx');
const { Collection } = await load('../web/src/pages-misc.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

/** Each page that a component's tabs show (or that opens from them): what to call it, its address, and the page. */
const PAGES: { name: string; path: string; at?: string; untitled?: boolean; screen: () => ReactElement }[] = [
  { name: 'Features', path: 'features', screen: () => createElement(FeaturesPage) },
  { name: 'New feature questions', path: 'features/new', screen: () => createElement(FeatureWizard) },
  { name: 'Future feature questions', path: 'features/future', screen: () => createElement(FeatureWizard, { future: true }) },
  { name: 'Feature detail', path: 'features/:fid', at: 'features/FEATURE', screen: () => createElement(FeatureDetail) },
  { name: 'Issues', path: 'issues', screen: () => createElement(IssuesPage) },
  // Planned screens has no page title of its own (it opens on a list of pages), so there is nothing to lower.
  { name: 'Design (planned screens)', path: 'design', untitled: true, screen: () => createElement(DesignTab) },
  { name: 'Design (real screenshots)', path: 'design', at: 'design?view=real', screen: () => createElement(DesignTab) },
  { name: 'QA', path: 'qa', screen: () => createElement(QaPage) },
  { name: 'Roadmap', path: 'roadmap', screen: () => createElement(Roadmap) },
  { name: 'Tasks', path: 'tasks', screen: () => createElement(Kanban) },
  { name: 'Decisions', path: 'decisions', screen: () => createElement(Collection, { kind: 'decision' }) },
  { name: 'Docs', path: 'docs', screen: () => createElement(Collection, { kind: 'doc' }) },
  { name: 'Debt', path: 'debt', screen: () => createElement(Collection, { kind: 'debt' }) },
];

/** A real, logged-in server with a component and a feature in it, and what the page shows, in the component or on its own. */
async function show(t: TestContext, p: (typeof PAGES)[number], where: 'component' | 'project') {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Latch', part_id: part.id } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  // The same layers the app has: the project (with its own scope), and in a component its layout, which draws the component's name.
  const routes = [{ element: createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null } })), children: [
    { path: `${base}/${p.path}`, element: p.screen() },
    { path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }, { path: p.path, element: p.screen() }] },
  ] }];
  const at = (p.at ?? p.path).replace('FEATURE', feature.id);
  const router = createMemoryRouter(routes, { initialEntries: [where === 'component' ? `${base}/n/${part.id}/${at}` : `${base}/${at}`] });
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
  return { box, part };
}

const levelOne = (box: FakeNode) => box.all().filter((n) => n.nodeName === 'H1' || (n.attributes.role === 'heading' && n.attributes['aria-level'] === '1'));
const levelTwoTitles = (box: FakeNode) => box.all().filter((n) => n.attributes.role === 'heading' && n.attributes['aria-level'] === '2');

for (const p of PAGES) {
  test(`headings: ${p.name} in a component has the component's name as its only top-level heading`, async (t) => {
    const { box, part } = await show(t, p, 'component');
    assert.match(box.textContent, new RegExp(part.title), 'the component page is on screen');
    assert.deepEqual(levelOne(box).map((n) => n.textContent), [part.title], `what is on screen: ${box.textContent}`);
    assert.equal(levelTwoTitles(box).length, p.untitled ? 0 : 1, 'the page title is shown one level down');
  });

  if (!p.untitled) test(`headings: ${p.name} on its own keeps its top-level heading`, async (t) => {
    const { box } = await show(t, p, 'project');
    const ones = levelOne(box);
    assert.equal(ones.length, 1, `what is on screen: ${box.textContent}`);
    assert.equal(ones[0].nodeName, 'H1');
    assert.equal(levelTwoTitles(box).length, 0, 'no page title one level down');
  });
}

test('headings: the page title one level down says the same words the top-level one would', async (t) => {
  const issues = PAGES.find((p) => p.name === 'Issues')!;
  assert.deepEqual(levelTwoTitles((await show(t, issues, 'component')).box).map((n) => n.textContent), ['Issues']);
  assert.deepEqual(levelOne((await show(t, issues, 'project')).box).map((n) => n.textContent), ['Issues']);
});
