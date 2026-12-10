// A design page that is open while it is changed somewhere else (Claude Code, or another tab) must not
// save its old copy over that change. With nothing unsaved it shows the newer version; with an unsaved
// change it says so in plain words and keeps both.
// The designer is drawn by React into just enough of a page to use it, and it talks to a real server.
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
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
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
const { createPageSaves, pageSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');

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
/** What the app listens for on the window and the document, so a test can say "you came back to this tab". */
const listeners = new Map<string, Set<() => void>>();
const events = {
  addEventListener: (name: string, f: () => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(f); },
  removeEventListener: (name: string, f: () => void) => { listeners.get(name)?.delete(f); },
};
const doc: any = Object.assign(new Node_(9, '#document', null), { visibilityState: 'visible' });
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
const win = { document: doc, HTMLIFrameElement: class {}, ...events };
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });
// React listens on the elements it draws into; only the app's own listeners are collected.
Object.assign(doc, events);

type T = { after(f: () => unknown): void };
const wait = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const comeBack = async () => { await act(async () => { for (const name of ['focus', 'visibilitychange']) for (const f of [...listeners.get(name) ?? []]) f(); }); await wait(100); };
const elements = (...types: string[]) => JSON.stringify(types.map((type) => newEl(type)));

/** A real, logged-in server with a component that has the pages "One" and "Two". `net.down` loses every save. */
async function server(t: T) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (net.down && init?.method && init.method !== 'GET') throw new TypeError('offline');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(async () => { net.down = false; pageSaves.forgetAnswers(); globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  const add = (name: string) => api.create({ kind: 'page', project_id: project.id, data: { name, part_id: part.id, elements: '[]' } });
  const one = await add('One'), two = await add('Two');
  const stored = (p: Entity) => store.get(p.id).data;
  const types = (p: Entity) => parseElements(stored(p).elements).map((e) => e.type);
  /** The same page changed somewhere else, which this tab is not told about. */
  const elsewhere = (p: Entity, data: Record<string, string>) => store.update(p.id, { data, actor: 'Claude Code' });
  const pages = () => store.list({ project_id: project.id, kind: 'page' });
  const until = async (read: () => unknown, expected: unknown) => {
    for (let i = 0; i < 200; i++) { if (JSON.stringify(read()) === JSON.stringify(expected)) return; await wait(); }
    assert.deepEqual(read(), expected);
  };
  return { app, store, net, project, part, one, two, stored, types, elsewhere, pages, until };
}

/** Draws the designer and lets you use it. */
async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(() => act(async () => root.unmount()));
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
    find, text: () => box.textContent as string, press: (label: string) => press(button(label)),
    show: (title: string) => press((n) => n.attributes.role === 'tab' && n.textContent === title),
    addElement: async (label: string) => { await press(button('+ Add element')); await press((n) => n.attributes.role === 'option' && n.textContent.startsWith(label)); },
    sizeMenu: () => press((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Size:')),
    type: async (id: string, value: string) => { const n = await find(byId(id)); await act(async () => props(n).onChange({ target: { value } })); },
    /** Types a new name in the "Page" menu and leaves the field; `meanwhile` happens while typing. */
    rename: async (name: string, meanwhile?: () => unknown) => {
      await press(button('Page ▾'));
      await act(async () => props(await find(byId('page-name'))).onFocus({ currentTarget: {} }));
      await meanwhile?.();
      const n = await find(byId('page-name'));
      await act(async () => props(n).onBlur({ target: { value: name } }));
    },
    value: async (id: string) => props(await find(byId(id))).value as string,
    outline: (count: number) => find((n) => n.nodeName === 'DIV' && n.textContent.startsWith(`Outline (${count})`)),
    alert: () => box.all().find((n: any) => n.attributes.role === 'alert')?.textContent as string | undefined,
  };
}

test('an edit in an open page does not save over a change made elsewhere, and says so', async (t) => {
  const { project, part, one, types, elsewhere } = await server(t);
  const ui = await designer(t, project, part.id);
  elsewhere(one, { elements: elements('slider', 'switch') });
  await ui.addElement('Separator line');
  await wait(900); // longer than the autosave waits
  assert.deepEqual(types(one), ['slider', 'switch']);
  assert.match(ui.alert() ?? '', /The page “One” was changed somewhere else/);
});

const note = /The page “One” was changed somewhere else \(another tab, or Claude Code\) while you had it open\. Your latest change is not saved, so nothing was written over\. Keep this tab open and press “Save mine as a copy” to keep both versions\./;
/** The pages by name, with the types of their elements. */
const all = (pages: () => Entity[]) => Object.fromEntries(pages().map((p) => [p.data.name, parseElements(p.data.elements).map((e) => e.type)]));

test('with nothing unsaved, coming back to the tab shows the newer version, and the next edit builds on it', async (t) => {
  const { project, part, one, types, elsewhere, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  await until(() => types(one), ['divider']);
  elsewhere(one, { elements: elements('slider', 'switch'), height: '300', surface: 'Window', samples: 'faces=3' });
  await comeBack();
  await ui.outline(2);
  assert.match(ui.text(), /“One” was changed somewhere else\. You now see the newer version\./);
  await ui.sizeMenu();
  assert.deepEqual([await ui.value('size-h'), await ui.value('surface'), await ui.value('samples')], ['300', 'Window', 'faces=3']);
  assert.equal(ui.alert(), undefined);
  await ui.addElement('Separator line');
  await until(() => types(one), ['slider', 'switch', 'divider']);
});

test('an open page also looks for changes on its own every few seconds, but not while the tab is hidden', async (t) => {
  const { project, part, one, elsewhere } = await server(t);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ui = await designer(t, project, part.id);
  doc.visibilityState = 'hidden';
  t.after(() => { doc.visibilityState = 'visible'; });
  elsewhere(one, { elements: elements('slider') });
  await act(async () => t.mock.timers.tick(10_000));
  await wait(100);
  await ui.outline(0);
  doc.visibilityState = 'visible';
  await act(async () => t.mock.timers.tick(10_000));
  await ui.outline(1);
});

test('a refresh keeps the same page open when the pages are put in another order elsewhere', async (t) => {
  const { store, project, part, one, two, types, until } = await server(t);
  const ui = await designer(t, project, part.id);
  store.reorder([two.id, one.id]);
  await comeBack();
  await ui.find((n) => n.attributes.role === 'tab' && n.textContent === 'One' && n.attributes['aria-selected'] === 'true');
  await ui.addElement('Separator line');
  await until(() => [types(one), types(two)], [['divider'], []]);
});

test('a newer version found while a change is waiting holds the change, and saving it as a copy keeps both', async (t) => {
  const { project, part, one, types, elsewhere, pages, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  elsewhere(one, { elements: elements('slider') });
  await comeBack(); // sooner than the autosave waits
  assert.match(ui.alert()!, note);
  assert.match(ui.text(), /Not saved/);
  assert.equal(pageSaves.mustAsk(), true);
  await ui.outline(1);
  await ui.addElement('Switch'); // still editing the version on screen
  await ui.show('Two');
  assert.match(ui.alert()!, note);
  await ui.show('One');
  await ui.outline(2);
  await wait(900);
  assert.deepEqual(types(one), ['slider']);

  await ui.press('Save mine as a copy');
  await until(() => all(pages), { One: ['slider'], Two: [], 'One (my version)': ['divider', 'switch'] });
  await ui.find((n) => n.textContent === 'Saved your version as “One (my version)”. The version changed elsewhere is kept too, as its own page.');
  assert.equal(ui.alert(), undefined);
  assert.deepEqual([pageSaves.held(project.id), pageSaves.state(one.id)], [[], 'idle']);
  // The copy is what is on screen now, and the other page shows the newer version.
  await ui.outline(2);
  await ui.addElement('Slider');
  await until(() => all(pages)['One (my version)'].length, 3);
  await ui.show('One');
  await ui.outline(1);
  await ui.addElement('Switch');
  await until(() => types(one), ['slider', 'switch']);
});

test('a copy that cannot be saved says why and keeps the change', async (t) => {
  const { net, project, part, one, types, elsewhere, pages, until } = await server(t);
  const ui = await designer(t, project, part.id);
  elsewhere(one, { elements: elements('slider') });
  await ui.addElement('Separator line');
  await ui.find((n) => n.attributes.role === 'alert');
  net.down = true;
  await ui.press('Save mine as a copy');
  await ui.find((n) => n.textContent.includes('The copy could not be saved: Can\'t reach your planner right now.'));
  assert.equal(pageSaves.mustAsk(), true);
  await ui.outline(1);
  net.down = false;
  await ui.press('Save mine as a copy');
  await until(() => all(pages), { One: types(one), Two: [], 'One (my version)': ['divider'] });
  assert.deepEqual(types(one), ['slider']);
});

test('a change to another part of the page is not written over, and does not get in the way', async (t) => {
  const { project, part, one, stored, types, elsewhere, until } = await server(t);
  const ui = await designer(t, project, part.id);
  elsewhere(one, { samples: 'faces=3' });
  await ui.addElement('Separator line'); // not yet seen here, so the server refuses the first try
  await until(() => types(one), ['divider']);
  assert.equal(stored(one).samples, 'faces=3');
  assert.equal(ui.alert(), undefined);
  await ui.sizeMenu();
  await ui.find((n) => n.attributes.id === 'samples' && n.value === 'faces=3');
});

test('a change that could not be sent does not overwrite what was saved elsewhere in the meantime', async (t) => {
  const { net, project, part, one, types, elsewhere } = await server(t);
  const ui = await designer(t, project, part.id);
  net.down = true;
  await ui.addElement('Separator line');
  await ui.find((n) => n.attributes.role === 'alert');
  elsewhere(one, { elements: elements('slider') });
  net.down = false;
  await ui.press('Try again');
  await ui.find((n) => n.textContent === 'Save mine as a copy');
  assert.match(ui.alert()!, note);
  assert.deepEqual(types(one), ['slider']);
});

test('renaming a page does not write over a name given elsewhere', async (t) => {
  const { project, part, one, stored, elsewhere } = await server(t);
  const ui = await designer(t, project, part.id);
  elsewhere(one, { name: 'Main' });
  await ui.rename('Home');
  await ui.find((n) => n.attributes.role === 'alert');
  assert.match(ui.alert()!, /The page “Home” was changed somewhere else/);
  assert.equal(stored(one).name, 'Main');
});

test('a name typed while the page was renamed elsewhere is not saved over the new one, and says so', async (t) => {
  const { project, part, one, stored, elsewhere } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.rename('Home', async () => { elsewhere(one, { name: 'Main' }); await comeBack(); });
  assert.match(ui.alert() ?? '', /This page was renamed to “Main” somewhere else while you were typing, so “Home” was not saved\. Rename it again/);
  assert.equal(stored(one).name, 'Main');
});

test('a new name is saved and shown at once', async (t) => {
  const { project, part, one, stored, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.rename('Home');
  await until(() => stored(one).name, 'Home');
  await ui.find((n) => n.attributes.role === 'tab' && n.textContent === 'Home');
  await ui.addElement('Separator line');
  await until(() => stored(one).elements !== '[]', true);
  assert.equal(ui.alert(), undefined);
});

test('a page deleted elsewhere while a change is waiting can still be saved as a copy', async (t) => {
  const { store, project, part, one, pages, until } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.addElement('Separator line');
  store.remove(one.id, true);
  await comeBack();
  assert.match(ui.alert()!, /The page “One” was deleted somewhere else while you had it open/);
  await ui.press('Save mine as a copy');
  await until(() => all(pages), { Two: [], 'One (my version)': ['divider'] });
  assert.deepEqual(pageSaves.held(project.id), []);
});

test('the planner refuses a change to an older version only when asked to, for the app and for tokens', async (t) => {
  const { app, store, one, elsewhere, stored } = await server(t);
  const tokens = new ApiTokens(store.db);
  const patch = (body: object, token: string) => app.request(`/api/entities/${one.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-forwarded-for': '192.168.1.6' }, body: JSON.stringify(body) });
  for (const scope of ['drafts', 'manager', 'admin', 'full'] as const) {
    const { token } = tokens.create(scope, scope);
    const read = store.get(one.id).updated_at;
    elsewhere(one, { samples: `before ${scope}` });
    // Text marked as Claude's, so that the weaker tokens are allowed to change it at all.
    store.db.prepare("UPDATE entities SET prov='{\"samples\":\"ai\"}' WHERE id=?").run(one.id);
    const refused = await patch({ data: { samples: scope }, if_updated_at: read }, token);
    assert.equal(refused.status, 409, scope);
    const body = await refused.json() as { error: string; changed: boolean; entity: Entity };
    assert.match(body.error, /changed somewhere else .* nothing was saved\. Reload the page/);
    assert.deepEqual([body.changed, body.entity.data.samples], [true, `before ${scope}`]);
    assert.equal(stored(one).samples, `before ${scope}`);
    assert.equal((await patch({ data: { samples: scope }, if_updated_at: store.get(one.id).updated_at }, token)).status, 200, scope);
    // Without the version, as every older caller sends it, nothing changes.
    assert.equal((await patch({ data: { samples: `${scope} again` } }, token)).status, 200, scope);
  }
  await assert.rejects(api.update(one.id, { data: { samples: 'app' }, if_updated_at: '2000-01-01T00:00:00.000Z' }), /changed somewhere else/);
  await api.update(one.id, { data: { samples: 'app' } });
  assert.equal(stored(one).samples, 'app');
});

test('every change gives a record a later version, even within the same millisecond', async (t) => {
  const { store, one } = await server(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(store.get(one.id).updated_at) });
  const a = store.update(one.id, { data: { samples: 'a' } }).updated_at;
  const b = store.update(one.id, { data: { samples: 'b' } }).updated_at;
  assert.ok(one.updated_at < a && a < b, `${one.updated_at} ${a} ${b}`);
});

test('a save that finds its page deleted says so, without waiting for the next look', async (t) => {
  const { store, project, part, one } = await server(t);
  const ui = await designer(t, project, part.id);
  store.remove(one.id, true);
  await ui.addElement('Separator line');
  await ui.find((n) => n.textContent === 'Save mine as a copy');
  assert.match(ui.alert()!, /The page “One” was deleted somewhere else/);
});

/** A page store on its own: `server` is what the planner holds, and a change to an older version is refused. */
function planner() {
  const entity = (data: Record<string, string>, at: number, id = 'p'): Entity =>
    ({ id, project_id: 'x', kind: 'page', title: data.name ?? '', status: '', data, flags: {}, prov: {}, approved: null, approved_at: null, updated_at: String(at) }) as unknown as Entity;
  const net = { loseAnswer: false };
  const held = { page: entity({ name: 'One', elements: 'a', samples: '' }, 1) };
  const send = async (id: string, body: { data: Record<string, string>; if_updated_at?: string }) => {
    if (id !== 'p') return entity(body.data, 9, id);
    if (body.if_updated_at !== held.page.updated_at) throw Object.assign(new Error('changed'), { status: 409, body: { changed: true, entity: held.page } });
    held.page = entity({ ...held.page.data, ...body.data }, Number(held.page.updated_at) + 1);
    if (net.loseAnswer) throw new Error('No connection.');
    return held.page;
  };
  return { entity, net, held, saves: createPageSaves(send) };
}

test('a save whose answer was lost is not mistaken for a change made elsewhere', async () => {
  const { net, held, saves } = planner();
  saves.seen('x', [held.page]);
  net.loseAnswer = true;
  saves.save('p', { data: { elements: 'ab' } });
  assert.equal(await saves.finish('p'), false);
  net.loseAnswer = false;
  saves.save('p', { data: { elements: 'abc' } });
  assert.equal(await saves.finish('p'), true);
  assert.deepEqual([saves.state('p'), held.page.data.elements], ['saved', 'abc']);
});

test('what is typed while a copy is being made goes to the copy, and the other version is left alone', async () => {
  const { entity, held, saves } = planner();
  saves.seen('x', [held.page]);
  held.page = entity({ name: 'One', elements: 'theirs', samples: '' }, 2);
  saves.save('p', { data: { elements: 'mine' } });
  assert.equal(await saves.finish('p'), false);
  let made!: (e: Entity) => void, asked: Record<string, string> = {};
  const copying = saves.keepCopy('p', (data) => { asked = data; return new Promise((done) => { made = done; }); });
  assert.equal(await saves.keepCopy('p', async () => assert.fail('only one copy at a time')), undefined);
  saves.save('p', { data: { samples: 'typed meanwhile' } });
  made(entity(asked, 3, 'copy'));
  await copying;
  assert.deepEqual(asked, { name: 'One (my version)', elements: 'mine', samples: '' });
  assert.equal(await saves.finish('copy'), true);
  assert.equal(saves.current(entity(asked, 3, 'copy')).data.samples, 'typed meanwhile');
  assert.equal(saves.current(held.page).data.elements, 'theirs');
  assert.deepEqual([saves.mustAsk(), held.page.data.samples], [false, '']);
});
