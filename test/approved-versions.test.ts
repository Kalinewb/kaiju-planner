// The earlier approved versions of a feature name the component, never show its id, and label an unknown key plainly.
// The feature page is drawn by React into just enough of a page, and talks to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { FunctionComponent, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { newEl } from '../shared/uikit.ts';
import { api } from '../web/src/api.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { FeatureDetail } = await load('../web/src/features.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');

class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  contains(n: Node_) { return n === this || this.all().includes(n); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };

/** A real, logged-in server with one project and component, which the web app's requests go to. */
async function server(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const top = await api.create({ kind: 'part', project_id: project.id, data: { name: 'Devices' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods', parent_id: top.id } });
  return { db, project, part };
}

/** Draws one page of the app at an address, inside the project, and lets you use it. */
async function open(t: T, project: object, nodeId: string | null, route: string, at: string, page: FunctionComponent) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: route, element: createElement(Fragment, null, createElement(page), createElement(ToastHost)) }] }], { initialEntries: [at] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  let drawn = true;
  const close = async () => { if (drawn) { drawn = false; await act(async () => root.unmount()); } };
  t.after(close);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) {
      const n = box.all().find(what); if (n) return n;
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  return {
    find, props, close, text: () => box.textContent as string,
    press: async (label: string, inside: (n: any) => boolean = button(label)) => { const n = await find(inside); await act(async () => props(n).onClick(event)); },
    choose: async (label: string, value: string) => { const n = await find((x) => x.attributes['aria-label'] === label); await act(async () => props(n).onChange({ target: { value } })); },
  };
}

/** A feature in a component, approved twice, so it has one earlier version. */
async function approvedTwice(t: T) {
  const s = await server(t);
  const feature = await api.create({ kind: 'feature', project_id: s.project.id, data: { name: 'Alerts', description: 'Tell me first', part_id: s.part.id } });
  await api.approve(s.project.id);
  await api.approve(feature.id);
  const changed = await api.update(feature.id, { data: { description: 'Tell me later' } });
  await api.approve(feature.id, changed.updated_at);
  return { ...s, feature };
}

/** Opens the feature and its earlier version. */
async function openEarlier(t: T, project: object, id: string) {
  const page = await open(t, project, null, '/features/:fid', `/features/${id}`, FeatureDetail);
  await page.find((n) => n.nodeName === 'SUMMARY' && n.textContent.startsWith('Earlier:'));
  const earlier = async () => (await page.find((n) => n.nodeName === 'PRE')).textContent as string;
  return { page, earlier };
}

test('an earlier version shows the component with its path, and its id appears nowhere', async (t) => {
  const { project, part, feature } = await approvedTwice(t);
  const { page, earlier } = await openEarlier(t, project, feature.id);
  await page.find((n) => n.nodeName === 'PRE' && n.textContent.includes('Devices › AirPods'));
  const text = await earlier();
  assert.match(text, /Component it belongs to: Devices › AirPods/);
  assert.ok(!page.text().includes(part.id), 'the component id is on screen');
});

test('after the component is deleted, an earlier version says so in plain words and shows no id', async (t) => {
  const { project, part, feature } = await approvedTwice(t);
  await api.remove(part.id, true);
  const { page, earlier } = await openEarlier(t, project, feature.id);
  await page.find((n) => n.nodeName === 'PRE' && n.textContent.includes('a component that was removed (see the Trash)'));
  assert.ok(!page.text().includes(part.id), 'the component id is on screen');
  assert.doesNotMatch(await earlier(), /Devices/);
});

test('when the component list cannot load, an earlier version shows no id', async (t) => {
  const { project, part, feature } = await approvedTwice(t);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).includes('kind=part') ? new Response(JSON.stringify({ error: 'down' }), { status: 500 }) : real(url, init);
  t.after(() => { globalThis.fetch = real; });
  const { page, earlier } = await openEarlier(t, project, feature.id);
  const text = await earlier();
  assert.match(text, /Component it belongs to: a component \(still loading\)/);
  assert.ok(!text.includes(part.id) && !page.text().includes(part.id), 'the component id is on screen');
});

test('an unknown key shows as "Other detail", never its name, and ordinary fields keep their label', async (t) => {
  const { db, project, feature } = await approvedTwice(t);
  const row = db.prepare('SELECT id, data FROM revisions WHERE entity_id = ?').get(feature.id) as { id: string; data: string };
  db.prepare('UPDATE revisions SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.data), secret_code_name: 'Blue heron' }), row.id);
  const { page, earlier } = await openEarlier(t, project, feature.id);
  await page.find((n) => n.nodeName === 'PRE' && n.textContent.includes('Other detail: Blue heron'));
  const text = await earlier();
  assert.ok(!page.text().includes('secret_code_name'));
  assert.match(text, /Feature name: Alerts/);
  assert.match(text, /Description: Tell me first/);
});
