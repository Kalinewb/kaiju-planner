// A second tap on a Roadmap or Dependencies button sends nothing more and shows no false error, and a new action clears an old one.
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
const { Roadmap, Dependencies } = await import(planningFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);

/** A project with two phases, a suggested feature in the first, and a suggested relationship between two features. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, name: string) => store.create({ kind, project_id: project.id, data: { name } });
  const phase = make('phase', 'First version'), later = make('phase', 'Later'), login = make('feature', 'Login'), search = make('feature', 'Search');
  const link = (from_id: string, to_id: string, type: string) => store.addLink({ project_id: project.id, from_id, to_id, type, confirmed: false });
  link(login.id, phase.id, 'phase_feature');
  link(search.id, login.id, 'depends_on');
  return { store, project, phase, later, login, search };
}

/**
 * Draws a screen with the planner's real records. Changes wait while `changes` is set and reads while `reads` is,
 * and every change fails while `broken` is. A change the planner refuses answers as the server would.
 */
async function show(t: TestContext, screen: FunctionComponent, { store, project, login, search }: ReturnType<typeof setup>) {
  const { createRoot } = await import('react-dom/client');
  const net = { broken: false, needsConfirmation: false, changes: null as null | Promise<void>, reads: null as null | Promise<void>, readsBroken: false, sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const [, , area, id] = path.split('/');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === '/api/ai/suggest-links') return reply({ note: '', suggestions: [{ from_id: login.id, to_id: search.id, type: 'related', reason: 'Both are about finding things.' }] });
    if (init.method && init.method !== 'GET') {
      net.sent.push(`${init.method} ${path}`);
      await net.changes;
      if (net.broken) throw new TypeError('fetch failed');
      try {
        if (init.method === 'DELETE') return reply({ ok: true, trash_id: store.removeLink(id) });
        if (path.endsWith('/confirm')) { store.confirmLink(id); return reply({ ok: true }); }
        if (path.endsWith('/status')) return net.needsConfirmation && !body.confirmed ? reply({ error: 'Please confirm', needsConfirmation: true }, 409) : reply(store.setStatus(id, body.status, body));
        if (area === 'reorder') return reply({ ok: true });
        if (area === 'trash') return reply(store.restore(id));
        if (path === '/api/entities') return reply(store.create(body));
        if (path === '/api/links' || path === '/api/ai/links') return reply(store.addLink(body));
      } catch (x) { return reply({ error: (x as Error).message }, 400); }
      assert.fail(`unexpected change ${url}`);
    }
    await net.reads;
    if (net.readsBroken) throw new TypeError('fetch failed');
    if (path.endsWith('/links')) return reply(store.links(project.id));
    if (path === '/api/entities') return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    return reply({ enabled: true });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // toasts and reloads wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(screen) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const label = (n: any): string => n.attributes['aria-label'] ?? n.textContent;
  const control = (name: string) => {
    const found = all().find((n) => (n.nodeName === 'BUTTON' || n.nodeName === 'SELECT') && label(n) === name);
    assert.ok(found, `no control "${name}"`);
    return found;
  };
  const run = async (what: () => unknown) => { await act(async () => { await what(); }); await settle(); };
  return {
    net, run,
    off: (name: string) => 'disabled' in control(name).attributes,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
    /** Presses a button without waiting for the planner, as a finger does. */
    tap: (name: string) => run(() => { void props(control(name)).onClick({}); }),
    choose: (name: string, value: string) => run(() => { void props(control(name)).onChange({ target: { value } }); }),
    type: (name: string, value: string) => run(() => props(all().find((n) => n.attributes['aria-label'] === name)).onChange({ target: { value } })),
    /** Submits the form that holds the field with this label, as Enter does. */
    submit: (name: string) => run(() => { let n = all().find((x) => x.attributes['aria-label'] === name); while (n.nodeName !== 'FORM') n = n.parentNode; void props(n).onSubmit({ preventDefault() {} }); }),
  };
}

/** Keeps the planner's answers waiting until the returned function is called. */
function hold(net: { changes: Promise<void> | null; reads: Promise<void> | null }, what: 'changes' | 'reads') {
  let release!: () => void;
  net[what] = new Promise<void>((done) => { release = done; });
  return () => { net[what] = null; release(); };
}

type View = Awaited<ReturnType<typeof show>>;
type Data = ReturnType<typeof setup>;
interface Case { screen: string; page: FunctionComponent; what: string; control: string; ready?: (v: View, d: Data) => Promise<void>; press: (v: View, d: Data) => Promise<void> }
const tap = (name: string) => (v: View) => v.tap(name);
const cases: Case[] = [
  { screen: 'Roadmap', page: Roadmap, what: 'Confirm', control: 'Confirm', press: tap('Confirm') },
  { screen: 'Roadmap', page: Roadmap, what: '✕', control: 'Remove Login from phase', press: tap('Remove Login from phase') },
  { screen: 'Roadmap', page: Roadmap, what: 'Move down', control: 'Move First version down', press: tap('Move First version down') },
  { screen: 'Roadmap', page: Roadmap, what: 'the phase status', control: 'Status of First version', press: (v) => v.choose('Status of First version', 'In progress') },
  { screen: 'Roadmap', page: Roadmap, what: 'Yes, it is completed', control: 'Status of First version', ready: async (v) => { v.net.needsConfirmation = true; await v.choose('Status of First version', 'Completed'); v.net.sent.length = 0; }, press: tap('Yes, it is completed') },
  { screen: 'Dependencies', page: Dependencies, what: 'Confirm', control: 'Confirm', press: tap('Confirm') },
  { screen: 'Dependencies', page: Dependencies, what: 'Remove', control: 'Remove', press: tap('Remove') },
  { screen: 'Dependencies', page: Dependencies, what: 'Add', control: 'Add', ready: async (v, d) => { await v.type('First feature', d.login.id); await v.type('Second feature', d.search.id); }, press: (v) => v.submit('First feature') },
  { screen: 'Dependencies', page: Dependencies, what: 'Add as possible (not confirmed)', control: 'Add as possible (not confirmed)', ready: (v) => v.tap('Suggest relationships'), press: tap('Add as possible (not confirmed)') },
];

for (const c of cases) {
  test(`${c.screen}: a second press of ${c.what} while the first is being sent sends nothing more`, async (t) => {
    const data = setup();
    const view = await show(t, c.page, data);
    await c.ready?.(view, data);
    const release = hold(view.net, 'changes');
    await c.press(view, data);
    assert.ok(view.off(c.control), 'the control is off while sending');
    await c.press(view, data);
    await view.run(release);
    assert.equal(view.net.sent.length, 1);
    assert.deepEqual(view.alerts(), []);
  });
}

// The request has been answered, but the list on screen is still the old one.
for (const c of cases.filter((x) => ['Confirm', '✕', 'Remove'].includes(x.what))) {
  test(`${c.screen}: a second press of ${c.what} before the list is read again sends nothing more`, async (t) => {
    const data = setup();
    const view = await show(t, c.page, data);
    const release = hold(view.net, 'reads');
    await c.press(view, data);
    await c.press(view, data);
    await view.run(release);
    assert.equal(view.net.sent.length, 1);
    assert.deepEqual(view.alerts(), []);
  });
}

// The change is made, but the list cannot be read again: the control must not stay off for good.
for (const c of cases.filter((x) => !x.what.startsWith('Add'))) {
  test(`${c.screen}: ${c.what} is on again when the list cannot be read after the change`, async (t) => {
    const data = setup();
    const view = await show(t, c.page, data);
    await c.ready?.(view, data);
    view.net.readsBroken = true;
    await c.press(view, data);
    assert.equal(view.net.sent.length, 1);
    assert.ok(!view.off(c.control));
  });
}

test('Roadmap: a control is on again after its change, and after Undo', async (t) => {
  const view = await show(t, Roadmap, setup());
  await view.tap('Remove Login from phase');
  await view.tap('Undo');
  assert.ok(!view.off('Remove Login from phase'));
  await view.choose('Status of First version', 'In progress');
  assert.ok(!view.off('Status of First version'));
});

const actions: { what: string; act: (v: View, d: Data) => Promise<void> }[] = [
  { what: 'changing a phase status', act: (v) => v.choose('Status of First version', 'In progress') },
  { what: 'adding a task', act: async (v) => { await v.type('Add a task to First version', 'Draw the screen'); await v.submit('Add a task to First version'); } },
  { what: 'adding a feature', act: (v, d) => v.choose('Add feature to First version', d.search.id) },
];

for (const a of actions) {
  test(`Roadmap: ${a.what} clears an earlier error`, async (t) => {
    const data = setup();
    const view = await show(t, Roadmap, data);
    view.net.broken = true;
    await view.tap('Confirm');
    assert.equal(view.alerts().length, 1);
    view.net.broken = false;
    await a.act(view, data);
    assert.deepEqual(view.alerts(), []);
  });
}

test('Roadmap: another action clears the error of a failed addition', async (t) => {
  const data = setup();
  const view = await show(t, Roadmap, data);
  view.net.broken = true;
  await view.choose('Add feature to First version', data.search.id);
  assert.equal(view.alerts().length, 1);
  view.net.broken = false;
  await view.tap('Confirm');
  assert.deepEqual(view.alerts(), []);
});

test('Dependencies: adding a suggestion clears an earlier error', async (t) => {
  const view = await show(t, Dependencies, setup());
  await view.tap('Suggest relationships');
  view.net.broken = true;
  await view.tap('Confirm');
  assert.equal(view.alerts().length, 1);
  view.net.broken = false;
  await view.tap('Add as possible (not confirmed)');
  assert.deepEqual(view.alerts(), []);
});
