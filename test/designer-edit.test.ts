// Editing in the design outline: moving, dragging, removing, duplicating, and undo and redo. Each is checked
// against what the server has saved. The designer is drawn by React into just enough of a page to use it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactNode } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { newEl, parseElements } from '../shared/uikit.ts';
import type { El } from '../shared/uikit.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The page and the window, which here remembers who listens for keys. Set before React is loaded.
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
const keys = new Set<(e: unknown) => void>();
const win = {
  document: doc, HTMLIFrameElement: class {},
  addEventListener(type: string, f: (e: unknown) => void) { if (type === 'keydown') keys.add(f); },
  removeEventListener(type: string, f: (e: unknown) => void) { if (type === 'keydown') keys.delete(f); },
};
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');
const { createRoot } = await import('react-dom/client');

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/**
 * A real, logged-in server whose component has page "One" (a separator line, a switch and a slider) and page "Two"
 * (a switch), with the designer drawn on "One".
 */
async function open(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  const add = (name: string, els: El[]) => api.create({ kind: 'page', project_id: project.id, data: { name, part_id: part.id, elements: JSON.stringify(els) } });
  const start = [newEl('divider'), newEl('switch'), newEl('slider')], other = [newEl('switch')];
  const one = await add('One', start), two = await add('Two', other);

  const scope = { nodeId: part.id, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }] }], { initialEntries: ['/design'] });
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const click = async (n: any, held: object = {}) => {
    assert.ok(!props(n).disabled, `the button "${n.textContent}" is switched off`);
    await act(async () => props(n).onClick({ preventDefault() {}, stopPropagation() {}, ctrlKey: false, metaKey: false, shiftKey: false, ...held }));
  };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === label;
  const press = async (label: string) => click(await find(button(label)));
  const rows = (): any[] => box.all().filter((n: any) => n.nodeName === 'LI' && props(n).draggable);
  const within = (row: any, what: (n: any) => boolean) => row.all().find(what);
  /** What the server has for a page, once everything waiting has been sent. */
  const saved = async (page = one) => {
    await act(async () => { assert.equal(await pageSaves.finish(page.id), true); });
    return parseElements((await api.get(page.id)).entity.data.elements);
  };
  await find(button('One'));
  for (let i = 0; i < 200 && rows().length !== start.length; i++) await wait();
  assert.equal(rows().length, start.length);

  return {
    one, two, saved, press,
    ids: async (page = one) => (await saved(page)).map((e) => e.id),
    start: start.map((e) => e.id), other: other.map((e) => e.id),
    /** Whether the button with this name can be pressed. */
    enabled: async (label: string) => !props(await find(button(label))).disabled,
    /** Presses the up or down button of the row at `i`. */
    move: async (i: number, way: 'up' | 'down') => click(within(rows()[i], (n) => n.nodeName === 'BUTTON' && n.attributes['aria-label']?.endsWith(` ${way}`))),
    /** Clicks the name of the row at `i`, with `held` keys down. */
    select: async (i: number, held: object = {}) => click(within(rows()[i], (n) => n.nodeName === 'BUTTON' && 'aria-pressed' in n.attributes), held),
    /** One step of a drag on the row at `i`. Says whether the browser's own handling was stopped. */
    drag: async (step: 'onDragStart' | 'onDragEnd' | 'onDrop', i: number) => {
      let stopped = false;
      await act(async () => props(rows()[i])[step]?.({ preventDefault() { stopped = true; } }));
      return stopped;
    },
    /** Opens a page by its tab, and waits until its elements are listed. */
    show: async (title: string, count: number) => {
      await click(await find((n) => n.attributes.role === 'tab' && n.textContent === title));
      await find((n) => n.nodeName === 'DIV' && n.textContent.startsWith(`Outline (${count})`));
    },
    /** Presses Ctrl and a key, with the cursor on an element of this kind. */
    ctrl: async (key: string, { shift = false, tag = 'BODY' } = {}) => {
      await act(async () => { for (const f of [...keys]) f({ key, ctrlKey: true, metaKey: false, shiftKey: shift, target: { tagName: tag }, preventDefault() {} }); });
    },
  };
}

test('the up and down buttons move an element', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  await ui.move(2, 'up');
  assert.deepEqual(await ui.ids(), [a, c, b]);
  await ui.move(0, 'down');
  assert.deepEqual(await ui.ids(), [c, a, b]);
});

test('dragging one row onto another moves the element there', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  await ui.drag('onDragStart', 0);
  assert.equal(await ui.drag('onDrop', 2), true);
  await ui.drag('onDragEnd', 2);
  assert.deepEqual(await ui.ids(), [b, c, a]);
});

test('after a cancelled drag, dropping text or a file on a row moves nothing', async (t) => {
  const ui = await open(t);
  await ui.drag('onDragStart', 0);
  await ui.drag('onDragEnd', 0);
  assert.equal(await ui.drag('onDrop', 2), true);   // the browser must not open what was dropped
  assert.deepEqual(await ui.ids(), ui.start);
  assert.equal(await ui.enabled('Undo'), false);
});

test('Remove takes the selected element away', async (t) => {
  const ui = await open(t);
  const [a, , c] = ui.start;
  await ui.select(1);
  await ui.press('Remove');
  assert.deepEqual(await ui.ids(), [a, c]);
});

test('Duplicate puts a copy with its own id after the selected element', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  await ui.select(1);
  await ui.press('Duplicate');
  const after = await ui.saved();
  assert.deepEqual(after.map((e) => e.type), ['divider', 'switch', 'switch', 'slider']);
  assert.deepEqual([after[0].id, after[1].id, after[3].id], [a, b, c]);
  assert.equal(new Set(after.map((e) => e.id)).size, 4);
  assert.deepEqual(after[2].props, after[1].props);
});

test('two selected elements are removed together', async (t) => {
  const ui = await open(t);
  await ui.select(0);
  await ui.select(2, { ctrlKey: true });
  await ui.press('Remove');
  assert.deepEqual(await ui.ids(), [ui.start[1]]);
});

test('the Undo and Redo buttons take a change back and make it again', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  assert.deepEqual([await ui.enabled('Undo'), await ui.enabled('Redo')], [false, false]);
  await ui.move(0, 'down');
  await ui.press('Undo');
  assert.deepEqual(await ui.ids(), [a, b, c]);
  await ui.press('Redo');
  assert.deepEqual(await ui.ids(), [b, a, c]);
});

test('Ctrl+Z undoes and Ctrl+Shift+Z redoes, but not while typing in a text box', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  await ui.move(0, 'down');
  for (const tag of ['INPUT', 'TEXTAREA']) await ui.ctrl('z', { tag });
  assert.deepEqual(await ui.ids(), [b, a, c]);
  await ui.ctrl('z');
  assert.deepEqual(await ui.ids(), [a, b, c]);
  await ui.ctrl('Z', { shift: true, tag: 'INPUT' });
  assert.deepEqual(await ui.ids(), [a, b, c]);
  await ui.ctrl('Z', { shift: true });
  assert.deepEqual(await ui.ids(), [b, a, c]);
});

test('Undo after switching pages does not bring the other page’s elements', async (t) => {
  const ui = await open(t);
  const [a, b, c] = ui.start;
  await ui.move(0, 'down');
  await ui.show('Two', 1);
  assert.equal(await ui.enabled('Undo'), false);
  await ui.ctrl('z');
  assert.deepEqual(await ui.ids(ui.two), ui.other);
  assert.deepEqual(await ui.ids(), [b, a, c]);
});
