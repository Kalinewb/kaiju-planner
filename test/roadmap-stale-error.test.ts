// An old Roadmap message goes when the next change starts: a retry that works leaves no message, and a second failure shows one again.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into and for its buttons to be pressed.
const scrolled: unknown[] = [];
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
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} focus() {}
  scrollIntoView() { scrolled.push(this); }
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Roadmap } = await import(planningFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);

/** The Roadmap of a project with one phase and one unplanned feature. Changes wait while `held` is set, and fail while `broken` is. */

/** The Roadmap of a project with one phase and one unplanned feature. While `broken` is set, every change fails in that way. */
async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const phase = store.create({ kind: 'phase', project_id: project.id, data: { name: 'First version' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login' } });
  const second = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Search' } });
  const net = { broken: null as null | 'offline' | 'error' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method && init.method !== 'GET') {
      if (net.broken === 'offline') throw new TypeError('fetch failed');
      if (net.broken === 'error') return reply({ error: 'SQLITE_BUSY: database is locked' }, 500);
      if (path === '/api/entities') return reply(store.create(JSON.parse(String(init.body))));
      if (path === '/api/links') return reply(store.addLink(JSON.parse(String(init.body))));
      if (path.endsWith('/status')) { const b = JSON.parse(String(init.body)); return reply(store.setStatus(path.split('/')[3], b.status, b.confirmed)); }
      assert.fail(`unexpected change ${url}`);
    }
    if (path.endsWith('/links')) return reply(store.links(project.id));
    if (path === '/api/entities') return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    return reply({ enabled: false });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Roadmap) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const field = (label: string) => all().find((n) => n.attributes['aria-label'] === label);
  return {
    store, project, phase, feature, second, net,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    typed: () => props(field('Add a task to First version')).value as string,
    async type(value: string) { await act(async () => { props(field('Add a task to First version')).onChange({ target: { value } }); }); },
    async submit() { await act(async () => { props(field('Add a task to First version').parentNode).onSubmit({ preventDefault() {} }); }); await settle(); },
    async choose(label: string, value: string) { await act(async () => { props(field(label)).onChange({ target: { value } }); }); await settle(); },
  };
}

type View = Awaited<ReturnType<typeof show>>;
// `first` is the action tried first, `next` a different one of the same kind for the second failure.
const actions: { name: string; run: (v: View, n: number) => Promise<void>; done: (v: View) => boolean }[] = [
  {
    name: 'changing a phase status',
    run: (v, n) => v.choose('Status of First version', n ? 'On hold' : 'In progress'),
    done: (v) => v.store.get(v.phase.id).status === 'In progress',
  },
  {
    name: 'adding a task',
    run: async (v, n) => { await v.type(n ? 'Buy seeds' : 'Choose the soil'); await v.submit(); },
    done: (v) => v.store.list({ project_id: v.project.id, kind: 'task' }).length === 1,
  },
  {
    name: 'adding a feature',
    run: (v, n) => v.choose('Add feature to First version', n ? v.second.id : v.feature.id),
    done: (v) => v.store.links(v.project.id).length === 1,
  },
];

for (const how of ['offline', 'error'] as const) {
  for (const a of actions) {
    test(`Roadmap: ${a.name} leaves no old message after a retry that works, and a second failure shows one (${how})`, async (t) => {
      const view = await show(t);
      view.net.broken = how;
      await a.run(view, 0);
      const first = view.alerts();
      assert.equal(first.length, 1, 'the first failure shows one message');
      assert.doesNotMatch(first[0], /SQLITE|fetch failed/);
      assert.equal(a.done(view), false);
      if (a.name === 'adding a task') assert.equal(view.typed(), 'Choose the soil', 'typed text is kept');
      view.net.broken = null;
      await a.run(view, 0);
      assert.equal(a.done(view), true);
      assert.deepEqual(view.alerts(), [], 'the old message is gone');
      view.net.broken = how;
      await a.run(view, 1);
      assert.equal(view.alerts().length, 1, 'a second failure shows a message');
      assert.doesNotMatch(view.alerts()[0], /SQLITE|fetch failed/);
      if (a.name === 'adding a task') assert.equal(view.typed(), 'Buy seeds');
    });
  }
}
