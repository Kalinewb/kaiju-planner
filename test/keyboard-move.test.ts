// Moving a component in Structure without dragging: the Move button on a row asks where it should live, lists only the
// places it can go, and moves it the way a drop does. The page talks to a real server.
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
import { screenSettler } from './settle.ts';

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

const load = async (file: string) => import(file);
const { Structure } = await load('../web/src/structure.tsx');
const { moveTargets } = await load('../web/src/move-targets.ts');

const unhandled: unknown[] = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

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
  const net = { fault: '' as '' | 'offline', asked: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    net.asked.push(`${init.method ?? 'GET'} ${url}`);
    if (net.fault === 'offline' && init.method === 'PATCH') throw new TypeError('offline');
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project } }), children: [{ path: '/', element: createElement(Structure) }] }]);
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = screenSettler(box, { quietMs: 100 });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: FakeNode) => boolean) => { const n = box.all().find(what); assert.ok(n, `not on screen: ${box.textContent}`); return n; };
  const press = async (what: (n: FakeNode) => boolean) => {
    const n = find(what);
    await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });
    await settle();
  };
  const dialog = () => box.all().find((n) => n.attributes.role === 'dialog');
  return {
    store, net, suite, plugin, addon, tools, box,
    parentOf: (id: string) => store.get(id)!.data.parent_id ?? '',
    /** Presses "Move <name>" on a row. */
    open: (name: string) => press((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === `Move ${name}`),
    dialog,
    choices: () => dialog()!.all().filter((n) => n.nodeName === 'OPTION').map((n) => n.textContent),
    choose: async (label: string) => {
      const select = dialog()!.all().find((n) => n.nodeName === 'SELECT')!;
      const option = select.all().find((n) => n.nodeName === 'OPTION' && n.textContent.startsWith(label))!;
      await act(async () => { props(select).onChange({ target: { value: props(option).value } }); });
    },
    confirm: () => press((n) => n.nodeName === 'BUTTON' && n.textContent === 'Move' && !n.attributes['aria-label']),
    cancel: () => press((n) => n.nodeName === 'BUTTON' && n.textContent === 'Cancel'),
    alert: () => box.all().find((n) => n.attributes.role === 'alert')?.textContent,
    /** Names of the rows in tree order, with how far each is indented. */
    rows: () => box.all().filter((n) => n.nodeName === 'DIV' && n.attributes.class?.includes('border-b') && n.attributes.class.includes('flex-wrap'))
      .map((n) => `${(props(n).style?.paddingLeft ?? 0) / 22}:${n.all().find((c) => c.nodeName === 'A')?.textContent}`),
    parts: () => store.list({ project_id: project.id, kind: 'part' }),
  };
}

test('allowed targets: the top level and every component except itself and what it holds', async (t) => {
  const ui = await show(t);
  const parts = ui.parts();
  const labels = (id: string) => moveTargets(parts, id).map((x: { label: string }) => x.label);
  assert.deepEqual(labels(ui.plugin.id), ['Top level (not inside anything)', 'Suite', 'Tools']);
  assert.deepEqual(labels(ui.suite.id), ['Top level (not inside anything)', 'Tools']);
  assert.deepEqual(labels(ui.addon.id), ['Top level (not inside anything)', 'Suite', 'Suite › Plugin', 'Tools']);
  assert.deepEqual(labels(ui.tools.id), ['Top level (not inside anything)', 'Suite', 'Suite › Plugin', 'Suite › Plugin › Addon']);
  // Where it lives now is marked, and only that one.
  assert.deepEqual((moveTargets(parts, ui.plugin.id) as { id: string; here: boolean }[]).filter((x) => x.here).map((x) => x.id), [ui.suite.id]);
  assert.deepEqual((moveTargets(parts, ui.suite.id) as { id: string; here: boolean }[]).filter((x) => x.here).map((x) => x.id), ['']);
});

test('every choice is one the planner accepts, and the ones left out it refuses', async (t) => {
  const ui = await show(t);
  for (const target of moveTargets(ui.parts(), ui.plugin.id) as { id: string; label: string }[]) {
    assert.doesNotThrow(() => ui.store.update(ui.plugin.id, { data: { parent_id: target.id } }), target.label);
  }
  ui.store.update(ui.plugin.id, { data: { parent_id: ui.suite.id } });
  assert.throws(() => ui.store.update(ui.plugin.id, { data: { parent_id: ui.addon.id } }), /inside something it contains/);
  assert.throws(() => ui.store.update(ui.plugin.id, { data: { parent_id: ui.plugin.id } }), /inside itself/);
});

test('every row has a Move button, and it asks where, with the choices as plain words', async (t) => {
  const ui = await show(t);
  assert.deepEqual(ui.rows(), ['0:Suite', '1:Plugin', '2:Addon', '0:Tools']);
  await ui.open('Plugin');
  assert.ok(ui.dialog(), 'a question opens');
  assert.equal(ui.dialog()!.attributes['aria-label'], 'Move "Plugin"');
  assert.deepEqual(ui.choices(), ['Top level (not inside anything)', 'Suite (where it is now)', 'Tools']);
  assert.match(ui.dialog()!.textContent, /Move it inside:/);
});

test('moving with the keyboard puts the component, and everything inside it, in its new place', async (t) => {
  const ui = await show(t);
  await ui.open('Plugin');
  await ui.choose('Tools');
  await ui.confirm();
  assert.equal(ui.dialog(), undefined, 'the question closes');
  assert.equal(ui.parentOf(ui.plugin.id), ui.tools.id);
  assert.equal(ui.parentOf(ui.addon.id), ui.plugin.id, 'what was inside comes along');
  assert.deepEqual(ui.rows(), ['0:Suite', '0:Tools', '1:Plugin', '2:Addon']);
  assert.equal(ui.alert(), undefined);
  // It is the same update a drop sends.
  assert.ok(ui.net.asked.includes(`PATCH /api/entities/${ui.plugin.id}`));
});

test('moving to the top level works', async (t) => {
  const ui = await show(t);
  await ui.open('Plugin');
  await ui.choose('Top level');
  await ui.confirm();
  assert.equal(ui.parentOf(ui.plugin.id), '');
  assert.deepEqual(ui.rows(), ['0:Suite', '0:Plugin', '1:Addon', '0:Tools']);
});

test('Cancel, or choosing where it already is, changes nothing and sends nothing', async (t) => {
  const ui = await show(t);
  await ui.open('Plugin');
  await ui.choose('Tools');
  await ui.cancel();
  assert.equal(ui.dialog(), undefined);
  await ui.open('Plugin');
  await ui.confirm();
  assert.equal(ui.dialog(), undefined);
  assert.equal(ui.parentOf(ui.plugin.id), ui.suite.id);
  assert.deepEqual(ui.net.asked.filter((a) => a.startsWith('PATCH')), []);
});

test('a move that fails says so in plain words and what to do, and leaves the component where it was', async (t) => {
  unhandled.length = 0;
  const ui = await show(t);
  ui.net.fault = 'offline';
  await ui.open('Plugin');
  await ui.choose('Tools');
  await ui.confirm();
  assert.equal(ui.alert(), 'Could not move "Plugin". Can\'t reach your planner right now. Check your connection, then try again.');
  assert.equal(ui.parentOf(ui.plugin.id), ui.suite.id);
  assert.deepEqual(ui.rows(), ['0:Suite', '1:Plugin', '2:Addon', '0:Tools']);
  // Trying again once the connection is back works and takes the message away.
  ui.net.fault = '';
  await ui.open('Plugin');
  await ui.choose('Tools');
  await ui.confirm();
  assert.equal(ui.alert(), undefined);
  assert.equal(ui.parentOf(ui.plugin.id), ui.tools.id);
  assert.deepEqual(unhandled, []);
});

test('a move the planner refuses shows the planner\'s own reason', async (t) => {
  const ui = await show(t);
  await ui.open('Plugin');
  await ui.choose('Tools');
  // The tree changed elsewhere while the question was open: Tools now lives inside the plugin.
  ui.store.update(ui.tools.id, { data: { parent_id: ui.addon.id } });
  await ui.confirm();
  assert.equal(ui.alert(), 'Could not move "Plugin". That would put it inside something it contains. Choose a different place.');
  assert.equal(ui.parentOf(ui.plugin.id), ui.suite.id);
});

test('the Move button and its question use the app\'s own buttons, so touch screens give them 44 px', () => {
  const source = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
  assert.match(source, /<Button variant="ghost" onClick=\{onMove\} aria-label=\{`Move \$\{p\.title\}`\}>Move<\/Button>/);
  assert.match(source, /<Confirm title=\{`Move /);
  // The choice is a select, which styles.css makes 44 px tall on touch screens.
  assert.match(readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8'), /button, select,[^{]*\{ min-height: 44px; \}/);
});
