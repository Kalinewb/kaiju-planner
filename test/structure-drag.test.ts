// Moving a component in Structure by dragging its row. The real page is drawn by React into just enough of a page, talks
// to a real server, and the row handlers are fired the way the browser fires them.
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const { Structure } = await import('../web/src/structure.tsx');
const TOP = 'Drop here to make it top-level';

/** A real, logged-in server holding Suite > Plugin > Addon and a separate top-level Tools, and the Structure page. */
async function show(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = (name: string, parent?: string) => store.create({ kind: 'part', project_id: project.id, data: { name, ...(parent ? { parent_id: parent } : {}) } });
  const suite = part('Suite'); const plugin = part('Plugin', suite.id); const addon = part('Addon', plugin.id); const tools = part('Tools');
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') !== 'GET') sent.push(`${init.method} ${url}`);
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project } }), children: [{ path: '/', element: createElement(Structure) }] }]);
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  /** Lets the page work until it shows what is expected. */
  async function until(what: string, shown: () => boolean) {
    const end = Date.now() + 5000;
    while (!shown()) {
      assert.ok(Date.now() < end, `never saw ${what} on screen: ${box.textContent}`);
      await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    }
  }
  const rows = () => box.all().filter((n) => n.nodeName === 'DIV' && n.attributes.class?.includes('border-b') && n.attributes.class.includes('flex-wrap'));
  const name = (row: FakeNode) => row.all().find((c) => c.nodeName === 'A')?.textContent;
  const outline = () => rows().map((n) => `${(props(n).style?.paddingLeft ?? 0) / 22}:${name(n)}`);
  const row = (title: string) => rows().find((n) => name(n) === title)!;
  const topBox = () => box.all().find((n) => n.nodeName === 'DIV' && n.textContent === TOP);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await until('the tree', () => rows().length === 4);

  const carried: Record<string, string> = {};
  const dataTransfer = { setData: (type: string, v: string) => { carried[type] = v; }, getData: (type: string) => carried[type] ?? '' };
  const event = { dataTransfer, preventDefault() {} };
  const fire = async (n: FakeNode, handler: string) => { await act(async () => { props(n)[handler](event); }); };
  return {
    sent, until, outline, topBox, suite, plugin, addon, tools, box,
    parentOf: (id: string) => store.get(id)!.data.parent_id ?? '',
    alert: () => box.all().find((n) => n.attributes.role === 'alert')?.textContent,
    patches: () => sent.filter((s) => s.startsWith('PATCH')),
    start: (title: string) => fire(row(title), 'onDragStart'),
    end: (title: string) => fire(row(title), 'onDragEnd'),
    dropOn: (title: string) => fire(row(title), 'onDrop'),
    dropOnTop: () => fire(topBox()!, 'onDrop'),
  };
}

test('dragging a row onto another moves it, and what is inside it, inside that one', async (t) => {
  const ui = await show(t);
  await ui.start('Plugin');
  await ui.dropOn('Tools');
  await ui.until('Plugin inside Tools', () => ui.outline().join() === '0:Suite,0:Tools,1:Plugin,2:Addon');
  assert.equal(ui.parentOf(ui.plugin.id), ui.tools.id);
  assert.equal(ui.parentOf(ui.addon.id), ui.plugin.id);
  assert.equal(ui.topBox(), undefined, 'the drop box goes away');
});

test('dragging a row onto "Drop here to make it top-level" makes it top level', async (t) => {
  const ui = await show(t);
  assert.equal(ui.topBox(), undefined, 'not shown until something is dragged');
  await ui.start('Plugin');
  assert.ok(ui.topBox(), 'the box shows while dragging');
  await ui.dropOnTop();
  await ui.until('Plugin at the top', () => ui.outline().join() === '0:Suite,0:Plugin,1:Addon,0:Tools');
  assert.equal(ui.parentOf(ui.plugin.id), '');
  assert.equal(ui.topBox(), undefined);
});

test('dropping a row onto itself sends nothing', async (t) => {
  const ui = await show(t);
  await ui.start('Plugin');
  await ui.dropOn('Plugin');
  await ui.until('the drop box gone', () => !ui.topBox());
  assert.deepEqual(ui.patches(), []);
  assert.equal(ui.parentOf(ui.plugin.id), ui.suite.id);
  assert.equal(ui.alert(), undefined);
});

test('dropping a row into its own contents says so in plain words and changes nothing', async (t) => {
  const ui = await show(t);
  await ui.start('Suite');
  await ui.dropOn('Addon');
  await ui.until('the message', () => !!ui.alert());
  assert.match(ui.alert()!, /^Could not move "Suite"\. /);
  assert.equal(ui.parentOf(ui.suite.id), '');
  assert.equal(ui.parentOf(ui.addon.id), ui.plugin.id);
  assert.deepEqual(ui.outline(), ['0:Suite', '1:Plugin', '2:Addon', '0:Tools']);
});

test('a drag that ends without a drop is forgotten: no drop box, and a later drop moves nothing', async (t) => {
  const ui = await show(t);
  await ui.start('Plugin');
  assert.ok(ui.topBox());
  await ui.end('Plugin');
  await ui.until('the drop box gone', () => !ui.topBox());
  // Something unrelated (text or a file) is then dropped on another row.
  await ui.dropOn('Tools');
  await ui.dropOn('Suite');
  assert.deepEqual(ui.patches(), []);
  assert.equal(ui.parentOf(ui.plugin.id), ui.suite.id);
  assert.deepEqual(ui.outline(), ['0:Suite', '1:Plugin', '2:Addon', '0:Tools']);
});
