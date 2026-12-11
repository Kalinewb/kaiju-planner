// On a feature's page each task name opens that task on the Tasks board, asking first when typed text would be lost.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Fragment, act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { unsaved } from '../web/src/unsaved.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The side panel moves the keyboard into itself and listens for keys.
Object.assign(FakeNode.prototype, { contains(this: FakeNode, n: unknown) { return n === this || this.all().includes(n as FakeNode); }, scrollIntoView() {}, querySelectorAll: () => [] });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const { FeatureDetail } = await load('features.tsx');
const { Kanban } = await load('planning.tsx');
const { LeaveGuard } = await load('leave-guard.tsx');
const { ScopeContext } = await load('scope.tsx');

const record = (id: string, kind: string, title: string, status: string, data: Record<string, string>) =>
  ({ id, project_id: 'p1', kind, title, status, data: { name: title, ...data }, flags: {}, prov: {}, approved: kind === 'feature' ? {} : null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' });
const feature = record('f1', 'feature', 'Water the plants', 'Idea', {});
const task = record('t1', 'task', 'Fit the hose', 'In progress', { feature_id: 'f1' });

const wait = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

/** The feature page and the Tasks board at their own addresses, with the app's own guard for unsaved text. */
async function open(t: TestContext, base: string) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (url.includes('experimental')) return reply({ read_first: true });
    if (url.includes('kind=task')) return reply([task]);
    if (url.includes('kind=feature')) return reply([feature]);
    if (url.includes('/entities/f1')) return reply({ entity: feature, revisions: [] });
    return reply([]);
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: '/p/p1' };
  const top = createElement(ScopeContext.Provider, { value: scope }, createElement(Fragment, null,
    createElement(Outlet, { context: { project: { id: 'p1' } } }), createElement(LeaveGuard)));
  const router = createMemoryRouter([{ path: '/', element: top, children: [
    { path: `${base}/features/:fid`, element: createElement(FeatureDetail) },
    { path: `${base}/tasks`, element: createElement(Kanban) },
  ] }], { initialEntries: [`${base}/features/f1`] });
  const box: any = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => {
    await act(async () => unsaved.pending()?.stay());
    await act(async () => root.unmount());
    router.dispose();
    globalThis.fetch = realFetch;
  });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await wait();
  const find = (what: (n: any) => boolean): any => box.all().find(what);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = () => ({ button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });
  return {
    router,
    link: () => find((n) => n.nodeName === 'A' && n.textContent === task.title),
    panel: () => find((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === task.title),
    status: () => find((n) => n.nodeName === 'SELECT' && n.textContent.includes('In progress') && n.textContent.includes('Completed')),
    async press() { await act(async () => props(this.link()).onClick(event())); await wait(); },
    async type(text: string) { await act(async () => props(find((n) => n.attributes['aria-label'] === 'New task name')).onChange({ target: { value: text } })); },
    async answer(how: 'stay' | 'leave') { assert.ok(unsaved.pending(), 'no question was asked'); await act(async () => unsaved.pending()![how]()); await wait(); },
  };
}

for (const base of ['/p/p1', '/p/p1/n/c1']) {
  test(`feature page: pressing a task opens it with its status (${base})`, async (t) => {
    const v = await open(t, base);
    const link = v.link();
    assert.ok(link, 'the task name is a link, so Tab reaches it and Enter opens it');
    assert.equal(link.attributes.href, `${base}/tasks?item=t1`);
    for (const c of ['tap-link', 'flex-1']) assert.ok(link.attributes.class.split(' ').includes(c), `the link has ${c}`);
    await v.press();
    assert.equal(v.router.state.location.pathname, `${base}/tasks`);
    assert.ok(v.panel(), 'the task is open in its panel');
    assert.ok(v.status(), 'its status can be changed there');
  });
}

test('feature page: a typed new task name is asked about before another task opens', async (t) => {
  const v = await open(t, '/p/p1');
  await v.type('Buy a nozzle');
  await v.press();
  assert.equal(v.router.state.location.pathname, '/p/p1/features/f1');
  await v.answer('stay');
  assert.equal(v.router.state.location.pathname, '/p/p1/features/f1');
  assert.equal(v.panel(), undefined);
  await v.press();
  await v.answer('leave');
  assert.equal(v.router.state.location.pathname, '/p/p1/tasks');
  assert.ok(v.panel(), 'the task is open after discarding');
});
