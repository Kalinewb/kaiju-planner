// The Add element list on a design page shows each element's plain name and nothing else: no kit code names
// such as "UBack" and no "not in kit". The design that Claude Code reads still names the kit pieces.
// The designer is drawn by React into just enough of a page to use it, and it talks to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { ELEMENTS, buildDesignSpec, newEl } from '../shared/uikit.ts';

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
const { DesignPage } = await load('../web/src/designer.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');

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
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });


/** A real, logged-in server with a component that has one page. */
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
  await api.create({ kind: 'page', project_id: project.id, data: { name: 'One', part_id: part.id, elements: '[]' } });
  return { project, part };
}

/** Draws the designer and lets you use it. */
async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  await find(button('One'));
  await act(async () => props(await find(button('+ Add element'))).onClick(event));
  const list = await find((n) => n.attributes.role === 'listbox');
  return {
    list, find, props,
    options: () => list.all().filter((n: any) => n.attributes.role === 'option').map((n: any) => n.textContent as string),
    /** The headings in the list. */
    headings: () => list.all().filter((n: any) => n.nodeName === 'DIV' && /\bfont-semibold\b/.test((n.attributes.class ?? n.attributes.className ?? ''))).map((n: any) => n.textContent as string),
    search: async (value: string) => { const box = await find((n) => n.attributes['aria-label'] === 'Search elements'); await act(async () => props(box).onChange({ target: { value } })); },
    listText: () => list.textContent as string,
  };
}

const KIT_NAMES = [...new Set(ELEMENTS.map((e) => e.kit).filter((k): k is string => !!k))];

test('every element is listed by its plain name only', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  assert.equal(ui.options().length, ELEMENTS.length);
  assert.deepEqual([...ui.options()].sort(), ELEMENTS.map((e) => e.label).sort());
});

test('the list has no kit code names and no "not in kit"', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  const text = ui.listText();
  assert.ok(KIT_NAMES.includes('UBack') && KIT_NAMES.length > 5, 'the kit mapping is still there');
  for (const name of KIT_NAMES) assert.ok(!text.includes(name), `${name} is on screen`);
  assert.ok(!ELEMENTS.some((e) => e.kit === null && text.includes('not in kit')));
  assert.doesNotMatch(text, /not in (the )?kit/i);
  assert.doesNotMatch(text, /\bU[A-Z][a-z]+/);
});

test('the headings are plain too', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  assert.deepEqual(ui.headings(), ['Layout', 'Controls', 'Feedback', 'More elements']);
});

test('searching by a code name finds nothing, searching by the plain name still works', async (t) => {
  const { project, part } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.search('UBack');
  assert.deepEqual(ui.options(), []);
  assert.match(ui.listText(), /Nothing matches/);
  await ui.search('not in kit');
  assert.deepEqual(ui.options(), []);
  await ui.search('page header');
  assert.deepEqual(ui.options(), ['Page header (back and close)']);
  await ui.search('slider');
  assert.deepEqual(ui.options(), ['Slider']);
});

test('the design Claude Code reads still names the kit pieces and the gaps', () => {
  const els = ['header', 'switch', 'slider'].map(newEl);
  const spec = buildDesignSpec('AirPods', [{ name: 'Main', elements: els }]);
  assert.match(spec.markdown, /UBack/);
  assert.match(spec.markdown, /USwitch/);
  assert.deepEqual(spec.gaps.map((g) => g.element), ['Slider']);
});
