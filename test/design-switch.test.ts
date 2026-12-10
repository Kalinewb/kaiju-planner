// Switching between design pages keeps the newest edits: a change made just before leaving a page is saved,
// coming back shows it, and the next change does not put old values over it. A save that fails says so.
// The designer is drawn by React into just enough of a page to use it, and it talks to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { act, createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { newEl, parseElements } from '../shared/uikit.ts';
import type { Entity } from '../shared/schema.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');
const { api } = await load('../web/src/api.ts') as typeof import('../web/src/api.ts');
const { UNSEEN, createPageSaves, pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');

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
  contains(n: Node_) { return n === this || this.all().includes(n); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** A real, logged-in server with a component that has the pages "One" and "Two". `net.down` loses every save. */
async function server(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (net.down && init?.method === 'PATCH') throw new TypeError('offline');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  const add = (name: string) => api.create({ kind: 'page', project_id: project.id, data: { name, part_id: part.id, elements: '[]' } });
  const one = await add('One'), two = await add('Two');
  const data = async (p: Entity) => (await api.get(p.id)).entity.data;
  const types = async (p: Entity) => parseElements((await data(p)).elements).map((e) => e.type);
  /** Waits for the server to have what is expected. */
  const until = async (read: () => Promise<unknown>, expected: unknown) => {
    for (let i = 0; i < 200; i++) { if (JSON.stringify(await read()) === JSON.stringify(expected)) return; await wait(); }
    assert.deepEqual(await read(), expected);
  };
  return { net, project, part, one, two, data, types, until };
}

/** Draws the designer and lets you use it. */
async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  let drawn = true;
  const close = async () => { if (drawn) { drawn = false; await act(async () => root.unmount()); } };
  t.after(close);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const press = async (what: (n: any) => boolean) => { const n = await find(what); await act(async () => props(n).onClick(event)); };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  const byId = (id: string) => (n: any) => n.attributes.id === id;
  await find(button('One'));
  return {
    find, close, text: () => box.textContent as string, press: (label: string) => press(button(label)),
    /** Opens a page by its tab. */
    show: (title: string) => press((n) => n.attributes.role === 'tab' && n.textContent === title),
    addElement: async (label: string) => { await press(button('+ Add element')); await press((n) => n.attributes.role === 'option' && n.textContent.startsWith(label)); },
    sizeMenu: () => press((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Size:')),
    type: async (id: string, value: string) => { const n = await find(byId(id)); await act(async () => props(n).onChange({ target: { value } })); },
    value: async (id: string) => props(await find(byId(id))).value as string,
    outline: (count: number) => find((n) => n.nodeName === 'DIV' && n.textContent.startsWith(`Outline (${count})`)),
    alert: () => box.all().find((n: any) => n.attributes.role === 'alert')?.textContent as string | undefined,
  };
}

test('an element added just before switching pages is kept, and the next one is added to it', async (t) => {
  const { project, part, one, two, types, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  await ui.show('Two');           // sooner than the autosave waits
  await ui.outline(0);
  await ui.addElement('Switch');  // must not cancel the save still due for "One"
  await ui.show('One');
  await ui.outline(1);
  await ui.addElement('Slider');
  await ui.outline(2);
  await until(() => types(one), ['divider', 'slider']);
  await until(() => types(two), ['switch']);
  // A second round, now that both are saved and the page list was never read again.
  await ui.show('Two');
  await ui.outline(1);
  await ui.show('One');
  await ui.outline(2);
  await ui.addElement('Separator line');
  await until(() => types(one), ['divider', 'slider', 'divider']);
});

test('leaving a page saves it at once, without waiting for the autosave delay', async (t) => {
  const { project, part, one } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  assert.equal(pageSaves.state(one.id), 'saving');
  assert.equal(pageSaves.busy(one.id), false);
  await ui.show('Two');
  assert.equal(pageSaves.busy(one.id) || pageSaves.state(one.id) === 'saved', true);
  assert.equal(await pageSaves.finish(one.id), true);
});

test('width, height, surface and sample values survive switching away, back and editing again', async (t) => {
  const { project, part, one, data, types, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.sizeMenu();
  await ui.type('surface', 'Menu card');
  await ui.type('size-h', '300');
  await ui.type('samples', 'faces=3');
  await ui.show('Two');
  assert.deepEqual([await ui.value('size-h'), await ui.value('surface'), await ui.value('samples')], ['', '', '']);
  await ui.show('One');
  assert.deepEqual([await ui.value('size-w'), await ui.value('size-h'), await ui.value('surface'), await ui.value('samples')], ['318', '300', 'Menu card', 'faces=3']);
  await ui.type('size-h', '320');
  await ui.addElement('Separator line');
  const saved = async () => { const { width, height, surface, samples } = await data(one); return { width, height, surface, samples }; };
  await until(saved, { width: '318', height: '320', surface: 'Menu card', samples: 'faces=3' });
  await until(() => types(one), ['divider']);
});

test('closing the designer saves what was waiting, and opening it again shows it', async (t) => {
  const { project, part, one, types, until } = await server(t);
  const first = await designer(t, project, part.id);
  await first.addElement('Separator line');
  await first.close();
  const again = await designer(t, project, part.id);
  await again.outline(1);
  await again.addElement('Switch');
  await until(() => types(one), ['divider', 'switch']);
});

test('an element copied to another page is there when you switch to it, and stays after an edit', async (t) => {
  const { project, part, two, types, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.show('Two');
  await ui.addElement('Slider');
  await ui.show('One');
  await ui.addElement('Separator line');
  const copy = await ui.find((n) => n.attributes['aria-label'] === 'Copy to another page');
  await act(async () => { copy[Object.keys(copy).find((k) => k.startsWith('__reactProps'))!].onChange({ target: { value: two.id } }); });
  await ui.find((n) => n.textContent === 'Copied 1 element to "Two".');
  await ui.show('Two');
  await ui.outline(2);
  await ui.addElement('Switch');
  await until(async () => (await types(two)).sort(), ['divider', 'slider', 'switch']);
});

for (const [what, id, value] of [['size', 'size-h', '300'], ['surface', 'surface', 'Window'], ['sample value', 'samples', 'user=anna']] as const) {
  test(`a ${what} that cannot be saved says so, is kept, and "Try again" saves it`, async (t) => {
    const { net, project, part, one, data, until } = await server(t);
    const key = id === 'size-h' ? 'height' : id;
    const ui = await designer(t, project, part.id);
    await ui.sizeMenu();
    net.down = true;
    await ui.type(id, value);
    await ui.find((n) => n.attributes.role === 'alert');
    assert.match(ui.alert()!, /Your latest change to the page “One” is not saved yet\. Keep this tab open and press “Try again”\. What went wrong: Can't reach your planner right now\./);
    assert.match(ui.text(), /Could not save/);
    assert.equal(pageSaves.mustAsk(), true);
    await ui.show('Two');
    assert.match(ui.alert()!, /page “One” is not saved/);
    await ui.show('One');
    assert.equal(await ui.value(id), value);
    assert.equal((await data(one))[key] ?? '', '');
    net.down = false;
    await ui.press('Try again');
    await until(async () => (await data(one))[key], value);
    await ui.find((n) => n.textContent === 'Saved ✓');
    assert.equal(ui.alert(), undefined);
    assert.equal(pageSaves.mustAsk(), false);
  });
}

test('a page is not deleted while its latest change is unsaved; once saved, Undo brings that change back', async (t) => {
  const { net, project, part, one, types } = await server(t);
  const ui = await designer(t, project, part.id);
  const remove = async () => {
    await ui.press('Page ▾');
    await ui.press('Delete page');   // in the menu
    const dialog = await ui.find((n) => n.attributes['aria-modal'] === 'true');
    const yes = dialog.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Delete page');
    await act(async () => yes[Object.keys(yes).find((k) => k.startsWith('__reactProps'))!].onClick({}));
  };
  net.down = true;
  await ui.addElement('Separator line');
  await remove();
  await ui.find((n) => n.textContent.startsWith('The page was not deleted'));
  assert.equal((await api.trash(project.id)).length, 0);
  net.down = false;
  await ui.press('Try again');
  await ui.addElement('Switch');
  await remove();                 // straight away: the waiting change goes first
  for (let i = 0; i < 200 && !(await api.trash(project.id)).length; i++) await wait();
  await api.restore((await api.trash(project.id))[0].id);
  assert.deepEqual(await types(one), ['divider', 'switch']);
});

const entity = (data: Record<string, string>, updated_at: string): Entity =>
  ({ id: 'p', project_id: 'x', kind: 'page', title: data.name ?? '', status: '', data, flags: {}, prov: {}, approved: null, approved_at: null, updated_at }) as unknown as Entity;

test('saves of one page go one at a time, so an older value cannot arrive last', async () => {
  const sent: Record<string, string>[] = []; const answer: (() => void)[] = [];
  const saves = createPageSaves((_id, { data }) => { sent.push(data); return new Promise((done) => answer.push(() => done(entity(data, '2')))); });
  saves.save('p', { data: { samples: 'a' } });
  saves.save('p', { data: { samples: 'ab' } });
  saves.save('p', { data: { samples: 'abc' } });
  assert.deepEqual(sent, [{ samples: 'a' }]);
  assert.equal(saves.current(entity({}, '1')).data.samples, 'abc');
  answer[0]();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, [{ samples: 'a' }, { samples: 'abc' }]);
  answer[1]();
  assert.equal(await saves.finish('p'), true);
  assert.equal(saves.state('p'), 'saved');
});

test('a list read after a save wins over the saved answer, and reading afresh forgets the answer', async () => {
  const saves = createPageSaves(async (_id, { data }) => entity({ name: 'Old name', ...data }, '2'));
  saves.save('p', { data: { height: '300' } });
  await saves.finish('p');
  assert.equal(saves.current(entity({ name: 'Old name' }, '1')).data.height, '300');
  assert.equal(saves.current(entity({ name: 'Renamed', height: '400' }, '3')).data.height, '400');
  saves.forgetAnswers();
  assert.equal(saves.current(entity({ height: '100' }, '1')).data.height, '100');
});

test('a save that fails after the designer has gone is announced, and closing the tab asks', async () => {
  let told = 0;
  const saves = createPageSaves(async () => { throw new Error('No connection.'); }, () => { told++; });
  const stop = saves.subscribe(() => {});
  saves.save('p', { data: { height: '1' } });
  assert.equal(await saves.finish('p'), false);
  assert.equal(told, 0); // on screen, the designer's own message says it
  stop();
  saves.flush('p');
  await saves.finish('p');
  assert.ok(told > 0);
  saves.forgetAnswers();
  assert.equal(saves.current(entity({}, '1')).data.height, '1'); // never forgotten while unsaved
  assert.equal(saves.mustAsk(), true);
  assert.match(UNSEEN, /Try again/);
  assert.match(readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'leave-guard.tsx'), 'utf8'), /warnBeforeUnload\(window, pageSaves\)/);
});
