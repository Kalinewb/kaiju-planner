// A side card says "Loading" or what went wrong, never "none", while its list has not arrived. Comments and the
// feature page are drawn by React into just enough of a page, and talk to a real server whose requests can be made to fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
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
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  return { app, from, project, part };
}

/** Draws one page of the app at an address, inside the project, and lets you use it. */
async function open(t: T, project: object, nodeId: string | null, route: string, at: string, page: FunctionComponent) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: route, element: createElement(page) }] }], { initialEntries: [at] });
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

const { Comments } = await load('../web/src/comments.tsx');

/** Makes every request whose address contains one of these words fail, as a dropped connection does. */
function failing(t: T, ...words: string[]) {
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (words.some((w) => String(url).includes(w))) throw new Error('Network down'); return before(url, init); };
  t.after(() => { globalThis.fetch = before; });
}

const feature = (t: T) => async () => {
  const { project } = await server(t);
  const f = await api.create({ kind: 'feature', project_id: project.id, data: { name: 'Alerts' } });
  await api.approve(project.id); await api.approve(f.id);
  return { project, f };
};

test('comments that failed to load say so and offer Try again, instead of "No comments yet."', async (t) => {
  const { project, f } = await feature(t)();
  failing(t, '/comments');
  const page = await open(t, project, null, '/c', '/c', () => createElement(Comments, { entityId: f.id }));
  const again = await page.find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Try again');
  assert.ok(page.find((n) => n.attributes.role === 'alert'));
  assert.match(page.text(), /Could not load the comments\. Check your connection, then press Try again\./);
  assert.doesNotMatch(page.text(), /No comments yet|Comments \(0\)/);
  assert.match(page.props(again).className, /min-h-11/);
});

test('comments that have not arrived yet say Loading, not "No comments yet."', async (t) => {
  const { project, f } = await feature(t)();
  const before = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {});
  t.after(() => { globalThis.fetch = before; });
  const page = await open(t, project, null, '/c', '/c', () => createElement(Comments, { entityId: f.id }));
  assert.match(page.text(), /Loading comments…/);
  assert.doesNotMatch(page.text(), /No comments yet|Comments \(0\)/);
});

test('an empty list that loaded still says "No comments yet." with its count', async (t) => {
  const { project, f } = await feature(t)();
  const page = await open(t, project, null, '/c', '/c', () => createElement(Comments, { entityId: f.id }));
  await page.find((n) => n.textContent === 'No comments yet.');
  assert.match(page.text(), /Comments \(0\)/);
});

for (const [name, word, gone, card] of [
  ['tasks', '/api/entities?', /No tasks yet/, 'Tasks'],
  ['relationships', '/links', /None confirmed|None\./, 'Relationships'],
  ['roadmap', '/links', /Not on the roadmap/, 'Roadmap'],
] as const) {
  test(`the ${name} card of a feature says it could not load, and the rest of the page still works`, async (t) => {
    const { project, f } = await feature(t)();
    // Only the lists this card needs fail; tasks are listed by kind, so match that request.
    const before = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (name === 'tasks' ? u.includes('kind=task') : u.includes(word)) throw new Error('Network down');
      return before(url, init);
    };
    t.after(() => { globalThis.fetch = before; });
    const page = await open(t, project, null, '/features/:fid', `/features/${f.id}`, FeatureDetail);
    await page.find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Try again');
    assert.match(page.text(), new RegExp(`Could not load the ${name}\\. Check your connection, then press Try again\\.`));
    assert.doesNotMatch(page.text(), gone);
    // The editor is still there.
    await page.find((n) => n.nodeName === 'H2' && n.textContent === card);
    await page.find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Generate brief');
  });
}

test('a feature with nothing yet still says "No tasks yet" and "Not on the roadmap"', async (t) => {
  const { project, f } = await feature(t)();
  const page = await open(t, project, null, '/features/:fid', `/features/${f.id}`, FeatureDetail);
  await page.find((n) => n.textContent === 'No tasks yet.');
  assert.match(page.text(), /Not on the roadmap/);
  assert.match(page.text(), /None confirmed/);
  assert.doesNotMatch(page.text(), /Could not load/);
});
