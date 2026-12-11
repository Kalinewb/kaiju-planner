// A component name with one very long word (a web address, a file path) must wrap inside its card, in the Structure tree and
// on the component page, instead of pushing the page wider than the screen. The test page cannot measure a layout, so this
// checks what lets the browser wrap it: the text may break inside a word, and every box around it, up to its card, may be
// narrower than that word (a flex or grid item is as wide as its longest word unless it has min-w-0).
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); } } });

const { NodeLayout, NodeOverview, Structure } = await import('../web/src/structure.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');
const { createRoot } = await import('react-dom/client');

const LONG = `https://example.com/${'averylongpathwithoutanybreaks'.repeat(6)}`;
const classes = (n: FakeNode) => (n.attributes.class ?? '').split(/\s+/);
const wraps = (n: FakeNode) => classes(n).some((c) => ['break-words', 'wrap-anywhere', '[overflow-wrap:anywhere]'].includes(c));
const hasFlexOrGrid = (n: FakeNode | null) => !!n && classes(n).some((c) => c === 'flex' || c === 'grid');

/** Every element that shows the long word itself (not just an element around it). */
function named(box: FakeNode) {
  return box.all().filter((n) => n.nodeType === 1 && n.textContent.includes(LONG) && !n.childNodes.some((c) => c.nodeType === 1 && c.textContent.includes(LONG)) && n.nodeName !== 'OPTION');
}

/** The name wraps, and so can each box between it and `stop`: a box in a flex row or a grid needs min-w-0 to be narrower than its word. */
function assertWraps(name: FakeNode, stop: (n: FakeNode) => boolean, what: string) {
  let inherits = false;
  for (let n: FakeNode | null = name; n; n = n.parentNode) inherits ||= wraps(n);
  assert.ok(inherits, `${what}: the name can break inside a long word`);
  for (let n: FakeNode | null = name; n && n.nodeType === 1; n = n.parentNode) {
    if (hasFlexOrGrid(n.parentNode) || n === name) assert.ok(classes(n).includes('min-w-0'), `${what}: <${n.nodeName.toLowerCase()} class="${n.attributes.class ?? ''}"> can shrink below its longest word`);
    if (stop(n)) return;
  }
  assert.fail(`${what}: not inside its card`);
}

async function setUp(t: TestContext) {
  kept.clear();
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: 'part' | 'feature', data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const gate = make('part', { name: LONG, description: LONG });
  make('part', { name: `Inner ${LONG}`.replace(' ', '-'), parent_id: gate.id });
  make('feature', { name: LONG, part_id: gate.id });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  const base = `/p/${project.id}`;
  const draw = async (path: string, routes: any[], ready: (box: FakeNode) => boolean) => {
    const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
    const shell = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project, reload() {}, error: null, expState: undefined } }));
    const router = createMemoryRouter([{ element: shell, children: routes }], { initialEntries: [path] });
    const box: FakeNode = doc.createElement('div');
    const root = createRoot(box as unknown as Element);
    t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    const end = Date.now() + 10_000;
    while (!ready(box)) {
      assert.ok(Date.now() < end, `never appeared: ${box.textContent}`);
      await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
    }
    return box;
  };
  return { gate, base, draw };
}

test('Structure tree: a long component name wraps inside its row', async (t) => {
  const { base, draw } = await setUp(t);
  const box = await draw(`${base}/structure`, [{ path: `${base}/structure`, element: createElement(Structure) }], (b) => named(b).length > 0);
  const links = named(box).filter((n) => n.nodeName === 'A');
  assert.ok(links.length >= 2, 'both components are in the tree');
  for (const link of links) assertWraps(link, (n) => n.nodeName === 'DIV' && classes(n).includes('border-b'), 'tree row');
});

test('component page: the name wraps in the heading, Inside, About and Features in here', async (t) => {
  const { gate, base, draw } = await setUp(t);
  const box = await draw(`${base}/n/${gate.id}`, [{ path: `${base}/n/:nid`, element: createElement(NodeLayout), children: [{ index: true, element: createElement(NodeOverview) }] }],
    (b) => b.all().some((n) => n.nodeName === 'H2' && n.textContent.startsWith('Features ')) && named(b).some((n) => n.nodeName === 'DD'));
  const insideCard = (n: FakeNode) => classes(n).includes('rounded-xl');
  const where = (heading: (h: FakeNode) => boolean) => box.all().find((n) => n.nodeName === 'H2' && heading(n))!.parentNode!.parentNode!;
  const inside = where((h) => h.textContent.startsWith('Inside '));
  const about = where((h) => h.textContent === 'About');
  const features = where((h) => h.textContent.startsWith('Features '));

  const h1 = box.all().find((n) => n.nodeName === 'H1')!;
  assertWraps(h1, (n) => n.nodeName === 'DIV' && classes(n).includes('justify-between'), 'page heading');
  const insideHeading = inside.all().find((n) => n.nodeName === 'H2')!;
  assert.ok(insideHeading.textContent.includes(LONG), 'the Inside heading names the component');
  assertWraps(insideHeading, insideCard, 'Inside heading');
  assertWraps(named(inside).find((n) => n.nodeName === 'A')!, insideCard, 'Inside list');
  const description = named(about).find((n) => n.nodeName === 'DD')!;
  assertWraps(description, insideCard, 'About');
  assertWraps(named(features).find((n) => n.nodeName === 'A')!, insideCard, 'Features in here');
  // The cards sit in a grid, so each must be allowed to be narrower than its content, and Edit details must stay whole.
  for (const card of [inside, about, features]) assert.ok(classes(card).includes('min-w-0'), 'the card can shrink');
  const edit = about.all().find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Edit details'))!;
  assert.ok(classes(edit).includes('shrink-0'), 'Edit details keeps its size beside a long heading');
});
