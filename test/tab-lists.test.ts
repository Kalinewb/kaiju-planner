// Screen readers get the right controls. A component page's row of links is navigation with the current page
// marked (aria-current), not a tab list of links. The Tree / Table / Map switcher on Structure is a real tab
// list: tab roles, aria-selected, one Tab stop, and Left / Right / Home / End to move.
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

const { Structure, NodeLayout, NodeOverview } = await import('../web/src/structure.tsx');
const { nextTab } = await import('../web/src/tabs.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');

/** A real, logged-in server with one component in it, and the screen at an address, drawn once loaded. */
async function show(t: TestContext, where: 'structure' | 'component', path = '') {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const routes = [{ element: createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null } })), children: [
    { path: `${base}/structure`, element: createElement(Structure) },
    { path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }, { path: 'features', element: createElement('p', null, 'Features go here') }] },
  ] }];
  const router = createMemoryRouter(routes, { initialEntries: [where === 'structure' ? `${base}/structure` : `${base}/n/${part.id}${path}`] });
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
  return { box };
}

const byRole = (box: FakeNode, role: string) => box.all().filter((n) => n.attributes.role === role);
const propsOf = (n: FakeNode): any => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const selected = (box: FakeNode) => byRole(box, 'tab').filter((n) => n.attributes['aria-selected'] === 'true').map((n) => n.textContent);

test('component page: the row of links is navigation, not a tab list', async (t) => {
  const { box } = await show(t, 'component');
  assert.equal(byRole(box, 'tablist').length, 0, 'no tab list on the component page');
  assert.equal(byRole(box, 'tab').length, 0, 'no tab roles on the component page');
  const navs = box.all().filter((n) => n.nodeName === 'NAV' && n.attributes['aria-label'] === 'Pages in this component');
  assert.equal(navs.length, 1, 'one labelled navigation holds the row');
  const links = navs[0].all().filter((n) => n.nodeName === 'A');
  assert.deepEqual(links.map((n) => n.childNodes[0]?.textContent), ['Overview', 'Features', 'Issues', 'Design', 'Test checklists', 'Roadmap']);
});

test('component page: the current page is marked with aria-current, and only that one', async (t) => {
  for (const [path, current] of [['', 'Overview'], ['/features', 'Features']] as const) {
    const { box } = await show(t, 'component', path);
    const nav = box.all().find((n) => n.nodeName === 'NAV' && n.attributes['aria-label'] === 'Pages in this component')!;
    const marked = nav.all().filter((n) => n.nodeName === 'A' && n.attributes['aria-current'] === 'page');
    assert.deepEqual(marked.map((n) => n.childNodes[0]?.textContent), [current], `at "${path}"`);
  }
});

test('component page: addresses stay the same', async (t) => {
  const { box } = await show(t, 'component');
  const nav = box.all().find((n) => n.nodeName === 'NAV' && n.attributes['aria-label'] === 'Pages in this component')!;
  const ends = nav.all().filter((n) => n.nodeName === 'A').map((n) => n.attributes.href.replace(/^.*\/n\/[^/]+/, ''));
  assert.deepEqual(ends, ['', '/features', '/issues', '/design', '/qa', '/roadmap']);
});

test('Structure view switcher: tab roles, aria-selected and a single Tab stop', async (t) => {
  const { box } = await show(t, 'structure');
  const lists = byRole(box, 'tablist');
  assert.equal(lists.length, 1);
  assert.equal(lists[0].attributes['aria-label'], 'View');
  const tabs = byRole(box, 'tab');
  assert.deepEqual(tabs.map((n) => n.textContent), ['Tree', 'Table', 'Map']);
  assert.deepEqual(selected(box), ['Tree']);
  assert.deepEqual(tabs.map((n) => n.attributes.tabindex), ['0', '-1', '-1'], 'only the chosen tab can be reached with Tab');
  const panel = byRole(box, 'tabpanel');
  assert.equal(panel.length, 1);
  assert.equal(panel[0].attributes['aria-labelledby'], tabs[0].attributes.id);
  assert.ok(tabs.every((n) => n.attributes['aria-controls'] === panel[0].attributes.id));
});

test('Structure view switcher: Left, Right, Home and End move to a tab and choose it', async (t) => {
  const { box } = await show(t, 'structure');
  const press = async (key: string) => {
    const current = byRole(box, 'tab').find((n) => n.attributes.tabindex === '0')!;
    let prevented = false;
    const focused: string[] = [];
    for (const n of byRole(box, 'tab')) n.focus = () => { focused.push(n.textContent); };
    await act(async () => { propsOf(current).onKeyDown({ key, preventDefault() { prevented = true; } }); });
    return { prevented, focused };
  };
  let r = await press('ArrowRight');
  assert.deepEqual(selected(box), ['Table']); assert.ok(r.prevented); assert.deepEqual(r.focused, ['Table']);
  assert.deepEqual(byRole(box, 'tab').map((n) => n.attributes.tabindex), ['-1', '0', '-1']);
  await press('ArrowRight'); assert.deepEqual(selected(box), ['Map']);
  await press('ArrowRight'); assert.deepEqual(selected(box), ['Tree'], 'Right wraps round to the first tab');
  await press('ArrowLeft'); assert.deepEqual(selected(box), ['Map'], 'Left wraps round to the last tab');
  await press('ArrowLeft'); assert.deepEqual(selected(box), ['Table']);
  await press('Home'); assert.deepEqual(selected(box), ['Tree']);
  r = await press('End'); assert.deepEqual(selected(box), ['Map']); assert.deepEqual(r.focused, ['Map']);
  r = await press('a'); assert.deepEqual(selected(box), ['Map'], 'other keys do nothing'); assert.equal(r.prevented, false);
});

test('Structure view switcher: clicking a tab still chooses it', async (t) => {
  const { box } = await show(t, 'structure');
  await act(async () => { propsOf(byRole(box, 'tab')[1]).onClick(); });
  assert.deepEqual(selected(box), ['Table']);
});

test('tab keys: where each key goes', () => {
  assert.equal(nextTab('ArrowRight', 0, 3), 1);
  assert.equal(nextTab('ArrowRight', 2, 3), 0);
  assert.equal(nextTab('ArrowLeft', 0, 3), 2);
  assert.equal(nextTab('ArrowLeft', 2, 3), 1);
  assert.equal(nextTab('Home', 2, 3), 0);
  assert.equal(nextTab('End', 0, 3), 2);
  assert.equal(nextTab('Enter', 0, 3), null);
  assert.equal(nextTab('ArrowRight', 0, 0), null);
});
