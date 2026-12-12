// Structure tree rows: every row's actions sit behind one "Actions" menu button. It opens by tap or key, closes on Escape,
// a choice, or a click or Tab elsewhere, and nothing in it waits on hovering. The page talks to a real server.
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
// The window keeps the listeners the menu adds, so a test can press a key or click somewhere else.
const listening = new Map<string, Set<(e: any) => void>>();
const win = {
  document: page, HTMLIFrameElement: class {},
  addEventListener(type: string, fn: (e: any) => void) { (listening.get(type) ?? listening.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener(type: string, fn: (e: any) => void) { listening.get(type)?.delete(fn); },
};
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const { Structure } = await import('../web/src/structure.tsx');

/** A real, logged-in server holding Suite > Plugin and a separate top-level Tools, and the Structure page. */
async function show(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = (name: string, parent?: string) => store.create({ kind: 'part', project_id: project.id, data: { name, ...(parent ? { parent_id: parent } : {}) } });
  const suite = part('Suite'); part('Plugin', suite.id); part('Tools');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;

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
    // A click goes through the menu's capture handler first, as it does in a browser.
    await act(async () => { const e = { preventDefault() {}, stopPropagation() {}, target: n }; props(n.parentNode)?.onClickCapture?.(e); props(n).onClick(e); });
    await settle();
  };
  const rows = () => box.all().filter((n) => n.nodeName === 'DIV' && n.attributes.class?.includes('border-b') && n.attributes.class.includes('flex-wrap'));
  const row = (name: string) => rows().find((r) => r.all().some((n) => n.nodeName === 'A' && n.textContent === name))!;
  const menu = (name: string) => row(name).all().find((n) => n.attributes.role === 'menu')!;
  const toggle = (name: string) => row(name).all().find((n) => n.nodeName === 'BUTTON' && n.attributes['aria-haspopup'] === 'menu')!;
  const isOpen = (name: string) => menu(name).attributes.hidden === undefined;
  return {
    box, rows, row, menu, toggle, isOpen, props,
    openMenu: (name: string) => press((n) => n === toggle(name)),
    /** The buttons a row shows on its own, and those inside its menu. */
    outside: (name: string) => row(name).all().filter((n) => n.nodeName === 'BUTTON' && !menu(name).all().includes(n) && n !== toggle(name)).map((n) => n.attributes['aria-label']),
    inside: (name: string) => menu(name).all().filter((n) => n.nodeName === 'BUTTON').map((n) => n.attributes['aria-label']),
    key: async (key: string) => { await act(async () => { for (const fn of [...(listening.get('keydown') ?? [])]) fn({ key, stopPropagation() {}, preventDefault() {} }); }); },
    elsewhere: async (type: 'pointerdown' | 'focusin') => { await act(async () => { for (const fn of [...(listening.get(type) ?? [])]) fn({ target: box }); }); },
    dialog: () => box.all().find((n) => n.attributes.role === 'dialog'),
  };
}

test('each row shows one named menu button; Add, Edit and Move sit inside it', async (t) => {
  const ui = await show(t);
  for (const name of ['Suite', 'Plugin', 'Tools']) {
    assert.equal(ui.toggle(name).attributes['aria-label'], `Actions for ${name}`);
    assert.match(ui.toggle(name).textContent, /Actions/);
    assert.deepEqual(ui.inside(name), [`Add something inside ${name}`, `Edit ${name}`, `Move ${name}`]);
    // Only the fold arrow (when it has something to fold) stands outside the menu.
    assert.deepEqual(ui.outside(name).filter((l) => !/^(Collapse|Expand) /.test(l)), [], name);
  }
});

test('the menu is closed to begin with, and says so to a screen reader', async (t) => {
  const ui = await show(t);
  assert.equal(ui.isOpen('Plugin'), false);
  assert.equal(ui.toggle('Plugin').attributes['aria-expanded'], 'false');
  assert.equal(ui.toggle('Plugin').attributes['aria-haspopup'], 'menu');
  assert.equal(ui.menu('Plugin').attributes['aria-label'], 'Actions for Plugin');
});

test('pressing the button opens the menu, and pressing it again closes it', async (t) => {
  const ui = await show(t);
  await ui.openMenu('Plugin');
  assert.equal(ui.isOpen('Plugin'), true);
  assert.equal(ui.toggle('Plugin').attributes['aria-expanded'], 'true');
  assert.equal(ui.isOpen('Suite'), false, 'other rows stay closed');
  await ui.openMenu('Plugin');
  assert.equal(ui.isOpen('Plugin'), false);
});

test('Escape closes the menu; other keys leave it open; nothing listens once it is closed', async (t) => {
  const ui = await show(t);
  assert.equal(listening.get('keydown')?.size ?? 0, 0, 'a closed menu listens for nothing');
  await ui.openMenu('Plugin');
  await ui.key('a');
  assert.equal(ui.isOpen('Plugin'), true);
  await ui.key('Escape');
  assert.equal(ui.isOpen('Plugin'), false);
  assert.equal(ui.toggle('Plugin').attributes['aria-expanded'], 'false');
  assert.equal(listening.get('keydown')?.size ?? 0, 0);
});

test('a click or Tab somewhere else closes the menu', async (t) => {
  const ui = await show(t);
  for (const type of ['pointerdown', 'focusin'] as const) {
    await ui.openMenu('Tools');
    assert.equal(ui.isOpen('Tools'), true);
    await ui.elsewhere(type);
    assert.equal(ui.isOpen('Tools'), false, type);
  }
});

test('choosing Move closes the menu and asks where to move it', async (t) => {
  const ui = await show(t);
  await ui.openMenu('Plugin');
  assert.equal(ui.isOpen('Plugin'), true);
  const move = ui.menu('Plugin').all().find((n) => n.attributes['aria-label'] === 'Move Plugin')!;
  await act(async () => { const e = { target: move }; ui.props(ui.menu('Plugin')).onClickCapture(e); ui.props(move).onClick(e); });
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  assert.equal(ui.isOpen('Plugin'), false);
  assert.equal(ui.dialog()?.attributes['aria-label'], 'Move "Plugin"');
});

test('arrow keys, Home and End move between the choices', async (t) => {
  const ui = await show(t);
  await ui.openMenu('Plugin');
  const buttons = ui.menu('Plugin').all().filter((n) => n.nodeName === 'BUTTON');
  const focused: FakeNode[] = [];
  for (const b of buttons) b.focus = () => { focused.push(b); (page as any).activeElement = b; };
  const go = (key: string) => act(async () => { ui.props(ui.menu('Plugin')).onKeyDown({ key, preventDefault() {} }); });
  (page as any).activeElement = buttons[0];
  await go('ArrowDown'); await go('ArrowDown'); await go('ArrowDown'); await go('ArrowUp'); await go('End'); await go('Home'); await go('x');
  assert.deepEqual(focused.map((b) => buttons.indexOf(b)), [1, 2, 0, 2, 2, 0]);
});

test('no control waits on hovering, and the buttons are the app\'s own, which touch screens make 44 px', () => {
  const source = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
  const menu = source.slice(source.indexOf('function RowMenu'), source.indexOf('function Row('));
  assert.ok(menu.length > 500);
  assert.doesNotMatch(menu, /hover|onMouse|group-|opacity-0|invisible/, 'a menu that shows on hover cannot be used by touch');
  assert.match(menu, /<Button ref=\{toggle\}/);
  assert.match(menu, /e\.key === 'Escape'/);
  // styles.css makes every button 44 px tall on touch screens; the choices are Buttons too.
  assert.match(readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8'), /@media \(pointer: coarse\) \{\s*button, select,[^{]*\{ min-height: 44px; \}/);
  const row = source.slice(source.indexOf('function Row('), source.indexOf('/** Choose where a component lives'));
  assert.equal(row.match(/<Button /g)!.length, 3, 'the three actions are the only buttons, all inside <RowMenu>');
  assert.ok(row.indexOf('<RowMenu') < row.indexOf('<Button variant="ghost" onClick={onAdd}') && row.indexOf('</RowMenu>') > row.indexOf('onClick={onMove}'));
});
