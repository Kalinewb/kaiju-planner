// Adding a task or a feature to a roadmap phase: it shows at once, is added once, and a failure keeps what was typed.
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
async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const phase = store.create({ kind: 'phase', project_id: project.id, data: { name: 'First version' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login' } });
  const net = { broken: null as null | 'offline' | 'error', held: null as null | Promise<void>, sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method && init.method !== 'GET') {
      net.sent.push(`${init.method} ${path}`);
      await net.held;
      if (net.broken === 'offline') throw new TypeError('fetch failed');
      if (net.broken === 'error') return reply({ error: 'SQLITE_BUSY: database is locked' }, 500);
      if (path === '/api/entities') return reply(store.create(JSON.parse(String(init.body))));
      if (path === '/api/links') return reply(store.addLink(JSON.parse(String(init.body))));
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
  const input = () => field('Add a task to First version');
  const form = () => input().parentNode;
  return {
    store, project, phase, feature, net, settle,
    text: () => box.textContent as string,
    bars: () => all().filter((n) => n.attributes.role === 'progressbar').map((n) => n.attributes['aria-valuenow']),
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    tasks: () => store.list({ project_id: project.id, kind: 'task' }),
    typed: () => props(input()).value as string,
    addDisabled: () => !!props(form().childNodes.find((n: any) => n.nodeName === 'BUTTON')).disabled,
    form,
    list: () => field('Add feature to First version'),
    listDisabled: () => !!props(field('Add feature to First version')).disabled,
    async type(value: string) { await act(async () => { props(input()).onChange({ target: { value } }); }); },
    async submit() { await act(async () => { props(form()).onSubmit({ preventDefault() {} }); }); await settle(); },
    async choose(value: string) { await act(async () => { props(field('Add feature to First version')).onChange({ target: { value } }); }); await settle(); },
    /** Makes changes wait until the returned function is called. */
    hold() { let free!: () => void; net.held = new Promise<void>((done) => { free = done; }); return async () => { await act(async () => free()); net.held = null; await settle(); }; },
  };
}

test('Roadmap: an added task is listed under its phase and counted without a reload', async (t) => {
  const view = await show(t);
  assert.match(view.text(), /Nothing planned in this phase yet\./);
  await view.type('  Choose the soil ');
  await view.submit();
  assert.match(view.text(), /Tasks in this phase.*Choose the soil/);
  assert.match(view.text(), /No features yet · 0 of 1 task done/);
  assert.match(view.text(), /Created task "Choose the soil"\./);
  assert.equal(view.typed(), '');
});

test('Roadmap: two quick submits create one task', async (t) => {
  const view = await show(t);
  const free = view.hold();
  await view.type('Choose the soil');
  // Both before React draws again, as with a held Enter key.
  const form = view.form();
  const { onSubmit } = form[Object.keys(form).find((k) => k.startsWith('__reactProps'))!];
  await act(async () => { onSubmit({ preventDefault() {} }); onSubmit({ preventDefault() {} }); });
  await view.submit();
  assert.equal(view.addDisabled(), true);
  assert.equal(view.net.sent.length, 1);
  await free();
  assert.equal(view.addDisabled(), false);
  assert.equal(view.tasks().length, 1);
});

test('Roadmap: what is typed while a task is being added is kept', async (t) => {
  const view = await show(t);
  const free = view.hold();
  await view.type('Choose the soil');
  await view.submit();
  await view.type('Buy seeds');
  await free();
  assert.equal(view.typed(), 'Buy seeds');
});

for (const how of ['offline', 'error'] as const) {
  test(`Roadmap: a failed task keeps the typed text and says so beside the form (${how})`, async (t) => {
    const view = await show(t);
    view.net.broken = how;
    await view.type('Choose the soil');
    await view.submit();
    assert.equal(view.typed(), 'Choose the soil');
    assert.deepEqual(view.alerts().map((n) => n.textContent), ['Could not add the task. Check your connection and try again.']);
    assert.equal(view.alerts()[0].parentNode, view.form().parentNode, 'the message is in the phase card');
    assert.doesNotMatch(view.text(), /SQLITE|fetch failed|Created task/);
    assert.equal(view.addDisabled(), false);
    view.net.broken = null;
    await view.submit();
    assert.deepEqual(view.alerts(), []);
    assert.equal(view.tasks().length, 1);
  });

  test(`Roadmap: a failed feature says so beside the list (${how})`, async (t) => {
    const view = await show(t);
    view.net.broken = how;
    await view.choose(view.feature.id);
    assert.deepEqual(view.alerts().map((n) => n.textContent), ['Could not add the feature to this phase. Check your connection and try again.']);
    assert.equal(view.alerts()[0].parentNode, view.list().parentNode);
    assert.doesNotMatch(view.text(), /SQLITE|fetch failed/);
    assert.equal(view.listDisabled(), false);
    view.net.broken = null;
    await view.choose(view.feature.id);
    assert.deepEqual(view.alerts(), []);
    assert.equal(view.store.links(view.project.id).length, 1);
  });
}

test('Roadmap: a feature chosen twice quickly is added once', async (t) => {
  const view = await show(t);
  const free = view.hold();
  await view.choose(view.feature.id);
  assert.equal(view.listDisabled(), true);
  await view.choose(view.feature.id);
  assert.equal(view.net.sent.length, 1);
  await free();
  assert.equal(view.store.links(view.project.id).length, 1);
});

test("Roadmap: a phase's bar follows its features, and its tasks are counted apart", async (t) => {
  const view = await show(t);
  view.store.approve(view.feature.id);
  view.store.setStatus(view.feature.id, 'Completed', true);
  view.store.addLink({ project_id: view.project.id, from_id: view.feature.id, to_id: view.phase.id, type: 'phase_feature' });
  await view.type('Choose the soil');
  await view.submit();
  assert.match(view.text(), /1 of 1 feature done · 0 of 1 task done/);
  assert.deepEqual(view.bars(), ['100']);
});
