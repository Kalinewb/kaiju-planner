// Conditions in the design builder (“Show only if…”, “Preview as user”, a duplicated page) and “Track as an issue”.
// The designer is drawn by React into just enough of a page to use it, against a real server held in memory.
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
import { ELEMENT_BY_TYPE, newEl, parseElements } from '../shared/uikit.ts';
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

// The page and the window. Set before React is loaded.
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
const win = { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');
const { ToastHost } = await load('../web/src/toast.tsx') as typeof import('../web/src/toast.tsx');
const { createRoot } = await import('react-dom/client');

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/**
 * A real, logged-in server with a Library component "UI kit" and a component "AirPods" whose page "One" holds `start`,
 * with the designer drawn on it, and the messages it shows.
 */
async function open(t: T, start: El[]) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  /** While true, the server's door is shut to anything new being saved. */
  let refusing = false;
  globalThis.fetch = async (url, init) => {
    if (refusing && init?.method === 'POST') return new Response(JSON.stringify({ error: 'The planner is not taking changes.' }), { status: 500 });
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const kit = await api.create({ kind: 'part', project_id: project.id, data: { name: 'UI kit', type: 'Library' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  const one = await api.create({ kind: 'page', project_id: project.id, data: { name: 'One', part_id: part.id, elements: JSON.stringify(start) } });

  const scope = { nodeId: part.id, includeInside: false, ids: null, base: '', projectBase: '' };
  const screen = createElement(Fragment, null, createElement(Outlet, { context: { project } }), createElement(ToastHost));
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, screen);
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }] }], { initialEntries: ['/design'] });
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  t.after(async () => {
    // Messages outlive the screen, so each is closed before the next test.
    for (const n of box.all().filter((x) => x.attributes['aria-label'] === 'Dismiss')) await act(async () => props(n).onClick());
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const click = async (n: any) => {
    assert.ok(!props(n).disabled, `the button "${n.textContent}" is switched off`);
    await act(async () => props(n).onClick({ preventDefault() {}, stopPropagation() {}, ctrlKey: false, metaKey: false, shiftKey: false }));
  };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === label;
  const rows = (): any[] => box.all().filter((n: any) => n.nodeName === 'LI' && props(n).draggable);
  for (let i = 0; i < 200 && rows().length !== start.length; i++) await wait();
  assert.equal(rows().length, start.length);

  return {
    project, kit, part, one,
    press: async (label: string) => click(await find(button(label))),
    refuse: () => { refusing = true; },
    /** Clicks the name of the row at `i` in the outline. */
    select: async (i: number) => click(rows()[i].all().find((n: any) => n.nodeName === 'BUTTON' && 'aria-pressed' in n.attributes)),
    /** Picks `value` in the list with this id. */
    choose: async (id: string, value: string) => {
      const list = await find((n) => n.nodeName === 'SELECT' && props(n).id === id);
      await act(async () => props(list).onChange({ target: { value } }));
    },
    previewAsUser: async () => {
      const tick = await find((n) => n.nodeName === 'INPUT' && n.parentNode.textContent.trim() === 'Preview as user');
      await act(async () => props(tick).onChange({ target: { checked: true } }));
    },
    /** The element drawn in the preview whose description starts like this, if it is drawn. */
    drawn: (name: string): any => box.all().find((n: any) => n.nodeName === 'DIV' && n.attributes.role === 'button' && n.attributes['aria-label']?.startsWith(name)),
    /** Waits for a message that says this. */
    message: async (text: string) => { await find((n) => (n.attributes.role === 'status' || n.attributes.role === 'alert') && n.textContent.includes(text)); },
    /** What the server has for a page, once everything waiting has been sent. */
    saved: async (id = one.id) => {
      await act(async () => { assert.equal(await pageSaves.finish(id), true); });
      return parseElements((await api.get(id)).entity.data.elements);
    },
    pages: () => api.list({ project: project.id, kind: 'page' }),
    issues: () => api.list({ project: project.id, kind: 'issue' }),
  };
}

const el = (type: string, props: Record<string, string>): El => { const e = newEl(type); return { ...e, props: { ...e.props, ...props } }; };

test('a condition chosen under “Show only if…” is saved on the element', async (t) => {
  const power = el('switch', { label: 'Power', on: 'false' }), row = el('row', { label: 'Network' });
  const ui = await open(t, [power, row]);
  await ui.select(1);
  await ui.choose('if-src', power.id);
  const [, after] = await ui.saved();
  assert.deepEqual([after.props.if_el, after.props.if_op], [power.id, 'is on']);
});

test('with “Preview as user” on, the element is hidden until the switch meets its condition', async (t) => {
  const power = el('switch', { label: 'Power', on: 'false' });
  const row = el('row', { label: 'Network', if_el: power.id, if_op: 'is on' });
  const ui = await open(t, [power, row]);
  const name = `${ELEMENT_BY_TYPE.row.label}: Network`;
  // While designing it stays on the page, so it can still be picked.
  assert.match(ui.drawn(name).attributes['aria-label'], /hidden by its condition/);
  await ui.previewAsUser();
  assert.equal(ui.drawn(name), undefined);
  await ui.press('Power');
  assert.ok(ui.drawn(name));
  await ui.press('Power');
  assert.equal(ui.drawn(name), undefined);
});

test('“Duplicate page” points the copy’s conditions at the copy’s own elements', async (t) => {
  const power = el('switch', { label: 'Power' }), sound = el('switch', { label: 'Sound' });
  const row = el('row', { label: 'Network', if_el: power.id, if_op: 'is on', if_join: 'or', if2_el: sound.id, if2_op: 'is off' });
  const ui = await open(t, [power, sound, row]);
  await ui.press('Page ▾');
  await ui.press('Duplicate page');
  await ui.message('Page duplicated.');
  const copy = (await ui.pages()).find((p) => p.title === 'One copy')!;
  const [a, b, c] = await ui.saved(copy.id);
  assert.equal(new Set([a.id, b.id, power.id, sound.id]).size, 4);
  assert.deepEqual([c.props.if_el, c.props.if_op, c.props.if_join, c.props.if2_el, c.props.if2_op], [a.id, 'is on', 'or', b.id, 'is off']);
  const original = (await ui.saved())[2];
  assert.deepEqual([original.props.if_el, original.props.if2_el], [power.id, sound.id]);
});

const missing = ELEMENT_BY_TYPE.viewfinder.label;
const title = `The UI kit has no ${missing.toLowerCase()}`;

test('“Track as an issue” files one issue against the Library component, and not a second one', async (t) => {
  const ui = await open(t, [newEl('viewfinder')]);
  await ui.press('⚠ 1 not in the UI kit');
  await ui.press('Track as an issue');
  await ui.message(`Added an issue: "${title}".`);
  await wait(60); // the screen reads the issues again
  await ui.press('Track as an issue');
  await ui.message(`Already tracked: "${title}".`);
  assert.deepEqual((await ui.issues()).map((i) => [i.title, i.data.part_id]), [[title, ui.kit.id]]);
});

test('a refused save of the issue shows “Could not add the issue.”', async (t) => {
  const ui = await open(t, [newEl('viewfinder')]);
  await ui.press('⚠ 1 not in the UI kit');
  ui.refuse();
  await ui.press('Track as an issue');
  await ui.message('Could not add the issue.');
  assert.deepEqual(await ui.issues(), []);
});
