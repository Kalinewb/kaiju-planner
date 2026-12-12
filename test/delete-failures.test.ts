// Deleting a picture or a checklist, and rejecting an idea, say so when they fail and leave everything as it was.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom';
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


const looksFile: string = '../web/src/looks.tsx';
const { LooksPage } = await import(looksFile);
const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);
const featuresFile: string = '../web/src/features.tsx';
const { FeatureWizard } = await import(featuresFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);

function setup() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const shot = store.create({ kind: 'shot', project_id: project.id, data: { name: 'Home screen', source: 'Real screenshot' } });
  const qa = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Login checks', items: JSON.stringify([{ id: 'a', text: 'Sign in works', state: 'todo' }]) } });
  return { store, project, shot, qa };
}

/** Draws a screen on the planner's real records. While `broken` is set, every change fails in that way. */
async function show(t: TestContext, screen: FunctionComponent, { store, project }: ReturnType<typeof setup>) {
  const { createRoot } = await import('react-dom/client');
  const net = { broken: null as null | 'offline' | 'error', sent: [] as string[], hold: null as null | Promise<void> };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const id = path.split('/')[3];
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method && init.method !== 'GET') {
      net.sent.push(`${init.method} ${path}`);
      if (path.endsWith('/status') && net.hold) await net.hold;
      if (net.broken && (init.method === 'DELETE' || path.endsWith('/status'))) {
        if (net.broken === 'offline') throw new TypeError('fetch failed');
        return reply({ error: 'The planner is busy. Try again.' }, 503);
      }
      if (init.method === 'DELETE') return reply({ ok: true, trash_id: store.remove(id, false) });
      if (path === '/api/entities') return reply(store.create({ kind: body.kind, project_id: body.project_id, data: body.data }));
      if (path.endsWith('/status')) return reply(store.setStatus(id, body.status));
      if (init.method === 'PATCH') return reply(store.update(id, { data: body.data }));
      assert.fail(`unexpected change ${init.method} ${url}`);
    }
    if (path === '/api/entities') return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    return reply({ enabled: false });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  let at = '';
  const Where = () => { at = useLocation().pathname; return null; };
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/start'] },
    createElement(ToastHost), createElement(Where),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(screen) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const named = (n: any) => n.attributes['aria-label'] ?? n.textContent;
  /** A button on the page, or inside the open question when `inside` names it. */
  const buttons = (name: string, inside?: string) => {
    const scope = inside ? all().find((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === inside) : box;
    return scope ? scope.all().filter((n: any) => n.nodeName === 'BUTTON' && named(n) === name) : [];
  };
  return {
    net, buttons, settle, props, all, at: () => at,
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    async press(name: string, inside?: string) {
      const [button] = buttons(name, inside);
      assert.ok(button, `no button "${name}"`);
      // A handler that rejects is what a browser would report as an unhandled rejection.
      await act(async () => { await assert.doesNotReject(async () => { await props(button).onClick({}); }); });
      await settle();
    },
  };
}

const plain = /SQLITE|fetch failed|TypeError|Error:/;

for (const how of ['offline', 'error'] as const) {
  test(`Pictures: a failed delete says so and the picture stays (${how})`, async (t) => {
    const data = setup();
    const view = await show(t, LooksPage, data);
    const card = view.all().find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Home screen'));
    assert.ok(card, 'the picture');
    await act(async () => { view.props(card).onClick({}); });
    await view.settle();
    await view.press('Delete');
    assert.match(view.text(), /Delete this picture\?/);
    view.net.broken = how;
    await view.press('Delete', 'Delete this picture?');
    assert.equal(view.net.sent.length, 1);
    assert.match(view.text(), /Could not delete the picture\. Check your connection and try again\./);
    assert.doesNotMatch(view.text(), plain);
    assert.doesNotMatch(view.text(), /Deleted "/);
    assert.doesNotMatch(view.text(), /Delete this picture\?/);
    assert.equal(view.buttons('Undo').length, 0);
    // The picture is still open and still there.
    assert.ok(view.all().some((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === 'Home screen'));
    assert.ok(data.store.list({ project_id: data.project.id, kind: 'shot' }).some((e) => e.id === data.shot.id), 'the picture is not in the trash');
  });
}

for (const how of ['offline', 'error'] as const) {
  test(`Checklists: a failed delete says so and the checklist stays (${how})`, async (t) => {
    const data = setup();
    const view = await show(t, QaPage, data);
    assert.match(view.text(), /Sign in works/);
    await view.press('Delete');
    view.net.broken = how;
    await view.press('Delete', 'Delete "Login checks"?');
    assert.equal(view.net.sent.filter((s) => s.startsWith('DELETE')).length, 1);
    assert.match(view.text(), /The checklist was not deleted\. Check your connection and try again\./);
    assert.doesNotMatch(view.text(), plain);
    assert.doesNotMatch(view.text(), /Deleted "/);
    assert.match(view.text(), /Sign in works/);
    assert.equal(view.buttons('Undo').length, 0);
    assert.ok(data.store.list({ project_id: data.project.id, kind: 'qa' }).some((e) => e.id === data.qa.id), 'the checklist is not in the trash');
  });
}

/** Types a name and goes on until the approval step. */
async function toApproval(view: Awaited<ReturnType<typeof show>>) {
  const name = view.all().find((n) => n.nodeName === 'INPUT' && n.attributes.id === 'name');
  assert.ok(name, 'the name box');
  await act(async () => { view.props(name).onChange({ target: { value: 'Dark mode' } }); });
  for (let i = 0; i < 12 && !view.buttons('Reject').length; i++) {
    const go = ['Next', 'Skip for now', 'Continue to approval'].flatMap((n) => view.buttons(n))[0];
    assert.ok(go, 'a button to go on');
    await act(async () => { await view.props(go).onClick({}); });
    await view.settle();
  }
  assert.equal(view.buttons('Reject').length, 1);
}

for (const how of ['offline', 'error'] as const) {
  test(`Reject: a failed reject says the idea was saved but not rejected, and stays on the page (${how})`, async (t) => {
    const data = setup();
    const view = await show(t, FeatureWizard, data);
    await toApproval(view);
    view.net.broken = how;
    const before = view.at();
    await view.press('Reject');
    assert.match(view.text(), /Reject this idea\?/);
    await view.press('Reject', 'Reject this idea?');
    assert.equal(view.alerts().length, 1);
    assert.match(view.text(), /Your idea is saved, but it was not rejected\. Press Reject to try again\./);
    assert.doesNotMatch(view.text(), plain);
    assert.doesNotMatch(view.text(), /Reject this idea\?|is now Rejected/);
    assert.equal(view.at(), before);
    assert.equal(view.buttons('Approve').length, 1, 'still on the approval step');
    const idea = data.store.list({ project_id: data.project.id, kind: 'feature' });
    assert.equal(idea.length, 1);
    assert.notEqual(idea[0].status, 'Rejected');
    // Once the connection is back, pressing Reject again works and leaves the page.
    view.net.broken = null;
    await view.press('Reject');
    await view.press('Reject', 'Reject this idea?');
    assert.notEqual(view.at(), before);
    assert.doesNotMatch(view.text(), /was not rejected/);
    assert.equal(data.store.get(idea[0].id).status, 'Rejected');
  });
}

test('Reject: a second press while the request runs sends nothing twice', async (t) => {
  const data = setup();
  const view = await show(t, FeatureWizard, data);
  await toApproval(view);
  await view.press('Reject');
  const [confirm] = view.buttons('Reject', 'Reject this idea?');
  let release!: () => void;
  view.net.hold = new Promise<void>((done) => { release = done; });
  await act(async () => {
    const first = view.props(confirm).onClick({});
    const second = view.props(confirm).onClick({});
    await view.settle();
    release();
    await Promise.all([first, second]);
  });
  await view.settle();
  assert.equal(view.net.sent.filter((s) => s.endsWith('/status')).length, 1);
});
