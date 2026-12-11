// With Four places on, a component page shows only the tabs that have something in them.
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const { NodeLayout, NodeOverview } = await import('../web/src/structure.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');
const { pageName } = await import('../web/src/page-title.ts');

/** A real server with one component, drawn at an address with the given experimental state. */
async function show(t: TestContext, expState: unknown, path = '', withDesign = false) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  if (withDesign) store.create({ kind: 'page', project_id: project.id, data: { name: 'Gate screen', part_id: part.id } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const routes = [{ element: createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null, expState } })), children: [
    { path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }, { path: 'roadmap', element: createElement('p', null, 'Roadmap here') }] },
  ] }];
  const router = createMemoryRouter(routes, { initialEntries: [`${base}/n/${part.id}${path}`] });
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
  return { box };
}

const row = (box: FakeNode) => box.all().find((n) => n.nodeName === 'NAV' && n.attributes['aria-label'] === 'Pages in this component')!;
const links = (box: FakeNode) => row(box).all().filter((n) => n.nodeName === 'A');
const names = (box: FakeNode) => links(box).map((n) => n.childNodes[0]?.textContent);
const more = (box: FakeNode) => row(box).all().find((n) => n.nodeName === 'BUTTON')!;
const on = { four_places: true };

test('Four places on, empty component: Overview, Features and Issues, and More (7)', async (t) => {
  const { box } = await show(t, on);
  assert.deepEqual(names(box), ['Overview', 'Features', 'Issues']);
  assert.equal(more(box).textContent.replace(/\s*[▴▾]$/, ''), 'More (7)');
  assert.equal(more(box).attributes['aria-expanded'], 'false');
  assert.equal(more(box).attributes['aria-label'], 'More (7), 7 pages in this component not shown');
});

test('Four places on: a component with a design page shows Design after Issues', async (t) => {
  const { box } = await show(t, on, '', true);
  assert.deepEqual(names(box), ['Overview', 'Features', 'Issues', 'Design']);
  assert.ok(more(box).textContent.startsWith('More (6)'));
});

test('Four places on: opening Roadmap directly shows its tab, marked as current', async (t) => {
  const { box } = await show(t, on, '/roadmap');
  assert.deepEqual(names(box), ['Overview', 'Features', 'Issues', 'Roadmap']);
  const marked = links(box).filter((n) => n.attributes['aria-current'] === 'page');
  assert.deepEqual(marked.map((n) => n.childNodes[0]?.textContent), ['Roadmap']);
});

test('Four places on: More opens the pages behind it', async (t) => {
  const { box } = await show(t, on);
  await act(async () => { const b = more(box); (b as any)[Object.keys(b).find((k) => k.startsWith('__reactProps$'))!].onClick(); });
  assert.equal(more(box).attributes['aria-expanded'], 'true');
  assert.deepEqual(names(box), ['Overview', 'Features', 'Issues', 'Design', 'Test checklists', 'Roadmap', 'Tasks', 'Decisions', 'Documentation', 'Technical debt']);
});

test('experimental settings failed, loading or off: today\'s six tabs and a plain More', async (t) => {
  for (const state of ['failed', 'loading', { four_places: false }, undefined]) {
    const { box } = await show(t, state);
    assert.deepEqual(names(box), ['Overview', 'Features', 'Issues', 'Design', 'Test checklists', 'Roadmap'], String(state));
    assert.ok(more(box).textContent.startsWith('More ') && !more(box).textContent.includes('('));
    assert.equal(more(box).attributes['aria-label'], undefined);
  }
});

test('More stays in view on a narrow screen: the tab row wraps, with experimental options off and on', async (t) => {
  for (const [state, path] of [[{ four_places: false }, ''], [on, ''], [on, '/roadmap']] as const) {
    const { box } = await show(t, state, path);
    const wraps = () => {
      const classes = (row(box).attributes.class ?? row(box).attributes.className ?? '').split(/\s+/);
      assert.ok(classes.includes('flex-wrap'), 'the row wraps onto a second line');
      assert.ok(!classes.some((c) => c.includes('overflow') || c.includes('nowrap')), 'nothing scrolls off the side');
      // Wrapping only moves the row's own children, so More and every tab must be one.
      assert.deepEqual(row(box).childNodes.filter((n) => n.nodeName === 'A' || n.nodeName === 'BUTTON'), [...row(box).all().filter((n) => n.nodeName === 'A' || n.nodeName === 'BUTTON')]);
      assert.ok(more(box).textContent.startsWith('More'));
    };
    wraps();
    await act(async () => { const b = more(box); (b as any)[Object.keys(b).find((k) => k.startsWith('__reactProps$'))!].onClick(); });
    wraps();
  }
});

test('every component tab is named as its page is', async (t) => {
  const { box } = await show(t, { four_places: false });
  await act(async () => { const b = more(box); (b as any)[Object.keys(b).find((k) => k.startsWith('__reactProps$'))!].onClick(); });
  const tabs = links(box).map((n) => [(n.attributes.href ?? '').split('/')[5] ?? '', n.childNodes[0]?.textContent]);
  assert.equal(tabs.length, 10);
  // The first tab is the component itself, which has no page name of its own.
  assert.deepEqual(tabs[0], ['', 'Overview']);
  for (const [address, label] of tabs.slice(1)) assert.equal(label, pageName(address!), address);
});
