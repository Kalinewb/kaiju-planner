// Words on the Progress page (Four places): a group heading reads 'Ideas (1)' with a visible space, also where the heading
// is laid out as flex (which drops a space between a text and an element), and the Dashboard link says what the Dashboard shows.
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
import type { Entity } from '../shared/schema.ts';
import { PLACE_LINKS } from '../web/src/places.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

let focused: any = null;
Object.assign(FakeNode.prototype, { focus(this: FakeNode) { focused = this; }, scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, scrollTo() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { ProgressPage } = await load('../web/src/progress-page.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

/** A real, logged-in server with one project, which the web app's requests go to. `net.offline` drops changes. */
async function planner(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { offline: false, read: [] as string[] };
  const send = (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') === 'GET') net.read.push(url);
    else {
    }
    return send(url, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  /** A feature that is an idea, or approved, or approved and then planned. */
  const add = (name: string, status: 'Idea' | 'Approved' | 'Planned' = 'Approved') => {
    const f = store.create({ kind: 'feature', project_id: project.id, data: { name } });
    if (status !== 'Idea') store.approve(f.id);
    if (status === 'Planned') store.setStatus(f.id, 'Planned');
    return f.id;
  };
  const list = (): Entity[] => store.list({ project_id: project.id, kind: 'feature' });
  const ids = () => list().map((f) => f.id);
  return { store, net, project, add, list, ids, send };
}
type Planner = Awaited<ReturnType<typeof planner>>;

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws one page of the project, with Build order on or off, and the corner messages. */
async function show(t: TestContext, { project }: Planner, page: unknown, on = true) {
  const { createRoot } = await import('react-dom/client');
  const context = { project, reload() {}, error: null, expState: { four_places: true, build_order: on } };
  const base = `/p/${project.id}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const frame = () => createElement(ScopeContext.Provider, { value: scope }, createElement(ToastHost), createElement(Outlet, { context }));
  const router = createMemoryRouter([{ element: createElement(frame), children: [{ path: '/', element: createElement(page as any) }] }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  focused = null;
  t.after(async () => { await act(async () => { for (let i = 1; i < 100; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  const buttons = (name: string) => elements().filter((n) => n.nodeName === 'BUTTON' && (props(n)['aria-label'] ?? n.textContent) === name);
  return {
    elements, buttons,
    text: (): string => box.textContent,
    /** The Move buttons on screen, by their labels. */
    moves: (): string[] => elements().filter((n) => n.nodeName === 'BUTTON' && props(n)['aria-label']?.startsWith('Move ')).map((n) => props(n)['aria-label']),
    /** The numbered rows, as "1. Title". */
    rows: (): string[] => elements().filter((n) => n.nodeName === 'OL').flatMap((ol) => ol.childNodes).map((li: any) => `${li.childNodes[0].textContent} ${li.all().find((n: any) => n.nodeName === 'A').textContent}`),
    headings: (): string[] => elements().filter((n) => n.nodeName === 'H2').map((n) => n.textContent),
    alerts: (): string[] => elements().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
    /** The corner messages, without the words on their buttons. */
    said: () => elements().filter((n) => n.attributes.class?.includes('enter-toast')).map((n) => n.childNodes[0].textContent as string),
    press: async (name: string) => { const [b] = buttons(name); assert.ok(b, `no button "${name}" on screen: ${box.textContent}`); await act(async () => { await props(b).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
  };
}

test('Progress: every group heading has a space before its count, and a flex heading also has a gap', async (t) => {
  const p = await planner(t);
  p.add('A Idea', 'Idea'); p.add('B'); p.add('C', 'Planned');
  for (const on of [false, true]) {
    const view = await show(t, p, ProgressPage, on);
    const headings = view.elements().filter((n) => n.nodeName === 'H2' && /\(\d+\)$/.test(n.textContent));
    assert.ok(headings.length === 2, view.headings().join(' | '));
    for (const h of headings) {
      assert.match(h.textContent, /^\S.* \(\d+\)$/, `no space before the count: "${h.textContent}"`);
      // Whitespace between a text and an element is dropped in a flex box, so the box must keep the two apart itself.
      if (/\bflex\b/.test(h.attributes.class ?? '')) assert.match(h.attributes.class, /\bgap(-x)?-\d/, `flex heading "${h.textContent}" has no gap: ${h.attributes.class}`);
    }
    assert.ok(view.headings().includes(on ? 'Next, in the order to build them (2)' : 'Next (2)'), view.headings().join(' | '));
    assert.ok(view.headings().includes('Ideas (1)'), view.headings().join(' | '));
  }
});

test('the Dashboard link keeps its name and says in plain words what the Dashboard shows', () => {
  const dash = PLACE_LINKS.progress.find((l) => l.to === 'dashboard')!;
  assert.equal(dash.label, 'Dashboard');
  assert.doesNotMatch(dash.hint, /before|had/i);
  assert.match(dash.hint, /work in progress/i);
  assert.ok(dash.hint.length > 20 && dash.hint.length <= 80, dash.hint);
  assert.match(dash.hint, /^[A-Z]/);
});
