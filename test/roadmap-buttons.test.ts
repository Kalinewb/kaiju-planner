// The Roadmap and Dependencies buttons say when they fail, and taking a feature out of a phase can be undone.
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

/** A project with one phase, a suggested feature in it, and a suggested relationship between two features. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, name: string) => store.create({ kind, project_id: project.id, data: { name } });
  const phase = make('phase', 'First version'), login = make('feature', 'Login'), search = make('feature', 'Search');
  const link = (from_id: string, to_id: string, type: string) => store.addLink({ project_id: project.id, from_id, to_id, type, confirmed: false });
  const planned = link(login.id, phase.id, 'phase_feature');
  const needs = link(search.id, login.id, 'depends_on');
  return { store, project, phase, planned, needs };
}

/** Draws a screen with the planner's real records. While `broken` is set, every change fails in that way. */
async function show(t: TestContext, screen: FunctionComponent, { store, project }: ReturnType<typeof setup>) {
  const { createRoot } = await import('react-dom/client');
  const net = { broken: null as null | 'offline' | 'error', trashIds: [] as string[], sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const id = path.split('/')[3];
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method && init.method !== 'GET') {
      net.sent.push(`${init.method} ${path}`);
      if (net.broken === 'offline') throw new TypeError('fetch failed');
      if (net.broken === 'error') return reply({ error: 'SQLITE_BUSY: database is locked' }, 500);
      if (init.method === 'DELETE') { const trash_id = store.removeLink(id); net.trashIds.push(trash_id); return reply({ ok: true, trash_id }); }
      if (path.startsWith('/api/trash/')) return reply(store.restore(id));
      if (path.endsWith('/confirm')) { store.confirmLink(id); return reply({ ok: true }); }
      assert.fail(`unexpected change ${url}`);
    }
    if (path.endsWith('/links')) return reply(store.links(project.id));
    if (path === '/api/entities') return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    return reply({ enabled: false });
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
  const buttons = (name: string) => all().filter((n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
  return {
    net, buttons,
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    /** Presses a button. A handler that rejects is what a browser would report as an unhandled rejection. */
    async press(name: string) {
      const [button] = buttons(name);
      assert.ok(button, `no button "${name}"`);
      await act(async () => { await assert.doesNotReject(async () => { await props(button).onClick({}); }); });
      await settle();
    },
    async choose(label: string, value: string) {
      const select = all().find((n) => n.attributes['aria-label'] === label);
      assert.ok(select, `no list "${label}"`);
      await act(async () => { await props(select).onChange({ target: { value } }); });
      await settle();
    },
  };
}

const failures = [
  { screen: 'Roadmap', page: Roadmap, button: 'Confirm', says: 'Could not confirm it. Check your connection and try again.' },
  { screen: 'Roadmap', page: Roadmap, button: 'Remove Login from phase', says: 'Could not take the feature out of this phase. Check your connection and try again.' },
  { screen: 'Dependencies', page: Dependencies, button: 'Confirm', says: 'Could not confirm it. Check your connection and try again.' },
  { screen: 'Dependencies', page: Dependencies, button: 'Remove', says: 'Could not remove it. Check your connection and try again.' },
];

for (const { screen, page: component, button, says } of failures) {
  for (const how of ['offline', 'error'] as const) {
    test(`${screen}: a failed “${button}” says so in plain words (${how})`, async (t) => {
      const data = setup();
      const view = await show(t, component, data);
      view.net.broken = how;
      await view.press(button);
      assert.equal(view.net.sent.length, 1);
      assert.deepEqual(view.alerts().map((n) => n.textContent), [says]);
      assert.ok(scrolled.includes(view.alerts()[0]), 'the message is scrolled into sight');
      assert.doesNotMatch(view.text(), /SQLITE|fetch failed|taken out|moved to the trash/);
      assert.equal(view.buttons('Undo').length, 0);
      assert.equal(data.store.links(data.project.id).length, 2);
      // Trying again once the connection is back works and takes the message away.
      view.net.broken = null;
      await view.press(button);
      assert.deepEqual(view.alerts(), []);
    });
  }
}

for (const how of ['offline', 'error'] as const) {
  test(`Roadmap: a failed phase completion closes the question and says so (${how})`, async (t) => {
    const data = setup();
    const view = await show(t, Roadmap, data);
    // The planner first asks for a confirmation; the confirmed request is the one that fails.
    const planner = globalThis.fetch;
    let confirmedSent = false;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (!url.endsWith('/status')) return planner(url, init);
      if (!JSON.parse(String(init.body)).confirmed) return new Response(JSON.stringify({ error: 'Please confirm', needsConfirmation: true }), { status: 409 });
      confirmedSent = true;
      if (how === 'offline') throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ error: 'SQLITE_BUSY: database is locked' }), { status: 500 });
    }) as typeof fetch;
    await view.choose('Status of First version', 'Completed');
    assert.match(view.text(), /Mark phase as completed\?/);
    await view.press('Yes, completed');
    assert.ok(confirmedSent);
    assert.deepEqual(view.alerts().map((n) => n.textContent), ['Could not mark "First version" as completed. Check your connection and try again.']);
    assert.doesNotMatch(view.text(), /Mark phase as completed\?|SQLITE/);
    assert.notEqual(data.store.get(data.phase.id).status, 'Completed');
  });
}

test('Roadmap: ✕ offers Undo with the trash id of the removed link, and Undo puts the feature back', async (t) => {
  const data = setup();
  const view = await show(t, Roadmap, data);
  await view.press('Remove Login from phase');
  assert.match(view.text(), /Feature taken out of this phase\./);
  assert.equal(view.buttons('Remove Login from phase').length, 0);
  assert.equal(view.net.trashIds.length, 1);
  await view.press('Undo');
  assert.equal(view.net.sent.at(-1), `POST /api/trash/${view.net.trashIds[0]}/restore`);
  assert.match(view.text(), /Feature put back in this phase\./);
  assert.equal(view.buttons('Remove Login from phase').length, 1);
  assert.ok(data.store.links(data.project.id).some((l) => l.id === data.planned.id));
});
