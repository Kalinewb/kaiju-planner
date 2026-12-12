// A component page shows one progress measure, worded as on the Dashboard (shared/progress.ts), and says plainly
// when it has no features. The real screen is drawn by React and talks to a real server holding its records in memory.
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
import { progressText } from '../shared/progress.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what these screens also ask of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); } } });

const { NodeLayout, NodeOverview } = await import('../web/src/structure.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');
const { ToastHost, dismiss } = await import('../web/src/toast.tsx');
const { createRoot } = await import('react-dom/client');

/** Waits until `ready` gives something back, so that nothing here depends on how fast the machine is. */
async function until<T>(ready: () => T | undefined | null | false, what: string): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const got = ready();
    if (got) return got;
    assert.ok(Date.now() < end, `never appeared: ${what}`);
    await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  }
}



/** Draws the page of a component "Gate" whose features have the given statuses; returns what the page says about progress. */
async function progressOf(t: TestContext, statuses: string[]) {
  kept.clear();
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const gate = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  statuses.forEach((status, i) => {
    const f = store.create({ kind: 'feature', project_id: project.id, data: { name: `Feature ${i + 1}`, part_id: gate.id } });
    store.db.prepare('UPDATE entities SET status = ?, approved = 1 WHERE id = ?').run(status, f.id);
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const base = `/p/${project.id}`;
  const projectScope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const shell = createElement(ScopeContext.Provider, { value: projectScope }, createElement(Outlet, { context: { project, reload() {}, error: null, expState: undefined } }), createElement(ToastHost));
  const router = createMemoryRouter([{ element: shell, children: [{ path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }] }] }], { initialEntries: [`${base}/n/${gate.id}`] });
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => { for (let id = 1; id <= 20; id++) dismiss(id); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const grid = await until(() => box.all().find((n) => n.attributes.class?.includes('grid-cols-2')), 'the figures');
  const siblings = grid.parentNode!.childNodes;
  const line = siblings[siblings.indexOf(grid) + 1];
  await until(() => grid.childNodes.length === 2 && line.textContent, 'the progress line');
  return {
    figures: grid.childNodes.map((card) => card.childNodes.map((n) => n.textContent).join(' ')),
    words: line.textContent,
    bars: line.all().filter((n) => n.attributes.role === 'progressbar').map((n) => n.attributes['aria-valuenow']),
    percent: /%/.test(grid.textContent + line.textContent),
  };
}

test('with no features the page says so once, in a small line, with no bar and no percentage', async (t) => {
  const p = await progressOf(t, []);
  assert.deepEqual(p.figures, ['0 Features', '0 Open tasks']);
  assert.equal(p.words, 'No features yet');
  assert.deepEqual(p.bars, []);
  assert.equal(p.percent, false);
});

test('with some features completed it says how many, in the Dashboard\'s words, with one bar', async (t) => {
  const p = await progressOf(t, ['Completed', 'In progress', 'Planned']);
  assert.equal(p.words, progressText(1, 3));
  assert.equal(p.words, '1 of 3 features done');
  assert.deepEqual(p.bars, ['33']);
  assert.deepEqual(p.figures, ['3 Features', '0 Open tasks']);
});

test('with every feature completed it says all of them are done and the bar is full', async (t) => {
  const p = await progressOf(t, ['Completed', 'Completed']);
  assert.equal(p.words, '2 of 2 features done');
  assert.deepEqual(p.bars, ['100']);
});

test('a Rejected feature is left out, as everywhere else', async (t) => {
  const p = await progressOf(t, ['Completed', 'Rejected']);
  assert.equal(p.words, '1 of 1 feature done');
  assert.deepEqual(p.figures, ['1 Features', '0 Open tasks']);
});
