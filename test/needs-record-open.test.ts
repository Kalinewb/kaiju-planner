// A link to a phase, test checklist, screenshot or screen page opens that record, and the Dashboard rows are links too.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Navigate, Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { NodeLayout, NodeOverview } = await load('../web/src/structure.tsx');
const { QaPage } = await load('../web/src/qa.tsx');
const { DesignTab } = await load('../web/src/design-tab.tsx');
const { Roadmap } = await load('../web/src/planning.tsx');
const { ProjectDashboard } = await load('../web/src/pages-projects.tsx');
const { KeepLinkedItem } = await load('../web/src/linked-item.ts');
const { ScopeContext } = await load('../web/src/scope.tsx');
const { LooksPage } = await load('../web/src/looks.tsx');
const { openUrl } = await load('../web/src/item-url.ts');

/** A real, logged-in server with two records of each kind (so the one opened is not just the first). */
async function setup(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const make = (kind: string, name: string, more: Record<string, string> = {}) => store.create({ kind, project_id: project.id, data: { name, part_id: part.id, ...more } });
  const records = {
    phase: [make('phase', 'Foundation phase', { end: '2999-03-05' }), make('phase', 'Second phase', { end: '2999-04-05' })],
    qa: [make('qa', 'First checklist'), make('qa', 'Second checklist')],
    shot: [make('shot', 'First picture'), make('shot', 'Second picture')],
    page: [make('page', 'First screen'), make('page', 'Second screen')],
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  return { store, project, part, records };
}

/** Opens an address in the same layers the app has, with the redirect from a component's old Screenshots address. */
async function visit(t: TestContext, s: Awaited<ReturnType<typeof setup>>, address: string) {
  const { createRoot } = await import('react-dom/client');
  const base = `/p/${s.project.id}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const routes = [{ element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project: s.project, reload() {}, error: null } })), children: [
    { path: base, element: createElement(ProjectDashboard) },
    { path: `${base}/roadmap`, element: createElement(Roadmap) },
    { path: `${base}/qa`, element: createElement(QaPage) },
    { path: `${base}/looks`, element: createElement(LooksPage) },
    { path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [
      { index: true, element: createElement(NodeOverview) },
      { path: 'qa', element: createElement(QaPage) },
      { path: 'design', element: createElement(DesignTab) },
      { path: 'looks', element: createElement(KeepLinkedItem, null, createElement(Navigate, { to: '../design?view=real', replace: true })) },
    ] },
  ] }];
  const router = createMemoryRouter(routes, { initialEntries: [address] });
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
  return { box, router };
}

for (const kind of ['phase', 'qa', 'shot', 'page'] as const) {
  test(`record open: a ${kind} link goes to its list page and names the record`, async (t) => {
    const s = await setup(t);
    const second = s.records[kind][1];
    const url = openUrl(second);
    assert.match(url, new RegExp(`\\?item=${second.id}$`), url);
    assert.equal(openUrl(s.records[kind][0]).split('?')[0], url.split('?')[0], 'the same list page');
  });
}

test('record open: a phase opens in its panel', async (t) => {
  const s = await setup(t);
  const { box } = await visit(t, s, openUrl(s.records.phase[1]));
  const panel = box.all().find((n) => n.attributes['aria-modal'] === 'true');
  assert.ok(panel, `a panel is open: ${box.textContent}`);
  assert.match(panel.textContent, /Second phase/);
  assert.doesNotMatch(panel.textContent, /Foundation phase/);
});

test('record open: a test checklist is the one shown, even when it is not the first', async (t) => {
  const s = await setup(t);
  const { box } = await visit(t, s, openUrl(s.records.qa[1]));
  const shown = box.all().filter((n) => n.nodeName === 'INPUT').map((n) => n.value);
  assert.ok(shown.includes('Second checklist'), `inputs: ${shown.join(' | ')}`);
  assert.ok(!shown.includes('First checklist'), `inputs: ${shown.join(' | ')}`);
});

test('record open: a screenshot opens in the viewer, also through a component’s old Screenshots address', async (t) => {
  const s = await setup(t);
  const url = openUrl(s.records.shot[1]);
  assert.match(url, /\/n\/[^/]+\/looks\?item=/);
  const { box, router } = await visit(t, s, url);
  assert.match(router.state.location.pathname, /\/design$/);
  assert.match(box.textContent, /Real screenshots/);
  const viewer = box.all().find((n) => n.attributes['aria-modal'] === 'true');
  assert.ok(viewer, `the picture is open: ${box.textContent}`);
  const titles = viewer.all().filter((n) => n.nodeName === 'INPUT').map((n) => n.value);
  assert.ok(titles.includes('Second picture') && !titles.includes('First picture'), `inputs: ${titles.join(' | ')}`);
  assert.equal(router.state.location.search, '?view=real', 'the screenshots tab stays, and the link is used up');
});

test('record open: a screen page is the one shown, even when it is not the first', async (t) => {
  const s = await setup(t);
  const { box } = await visit(t, s, openUrl(s.records.page[1]));
  assert.match(box.textContent, /Second screen/);
  const selected = box.all().filter((n) => n.attributes['aria-current'] === 'true' || n.attributes['aria-selected'] === 'true').map((n) => n.textContent);
  assert.ok(selected.some((x) => /Second screen/.test(x)), `selected: ${selected.join(' | ')}`);
  assert.ok(!selected.some((x) => /First screen/.test(x)), `selected: ${selected.join(' | ')}`);
});

test('record open: a screen page with no component opens the Dashboard, since it has no page of its own', async (t) => {
  const s = await setup(t);
  const lost = s.store.create({ kind: 'page', project_id: s.project.id, data: { name: 'Lost screen' } });
  assert.equal(openUrl(lost), `/p/${s.project.id}`);
  const { box } = await visit(t, s, openUrl(lost));
  assert.ok(box.all().some((n) => n.nodeName === 'H2' && n.textContent === 'Work in progress'), 'the Dashboard is on screen');
});

test('record open: the Dashboard card is called Work in progress, and upcoming milestones open their phase', async (t) => {
  const s = await setup(t);
  const { box } = await visit(t, s, `/p/${s.project.id}`);
  const heads = box.all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent);
  assert.ok(heads.includes('Work in progress'), heads.join(' | '));
  assert.ok(!heads.includes('Needs your attention'));
  const links = box.all().filter((n) => n.nodeName === 'A');
  for (const phase of s.records.phase) {
    const link = links.find((a) => a.textContent === phase.title);
    assert.equal(link?.attributes.href, openUrl(phase), phase.title);
    assert.match(link!.attributes.class, /\btap-link\b/);
  }
});

test('record open: a task in progress on the Dashboard opens that task', async (t) => {
  const s = await setup(t);
  const feature = s.store.create({ kind: 'feature', project_id: s.project.id, data: { name: 'Latch', part_id: s.part.id } });
  s.store.approve(feature.id);
  const task = s.store.create({ kind: 'task', project_id: s.project.id, data: { name: 'Oil the hinge', feature_id: feature.id } });
  s.store.setStatus(task.id, 'In progress', true);
  const { box } = await visit(t, s, `/p/${s.project.id}`);
  const link = box.all().find((n) => n.nodeName === 'A' && n.textContent === 'Oil the hinge');
  assert.equal(link?.attributes.href, openUrl(task));
});
