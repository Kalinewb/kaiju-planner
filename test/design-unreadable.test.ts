// A saved design page that this version cannot read (an import file is stored without that check) must never pass
// for an empty one: a message says so, and nothing the designer does writes or copies over the stored design.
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
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {} click() {}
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

/** Draws the designer and lets you use it. */
async function designer(t: T, project: object, nodeId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(Fragment, null, createElement(DesignPage), createElement(ToastHost)) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(() => act(async () => { for (const n of box.all().filter((x: any) => x.attributes['aria-label'] === 'Dismiss')) props(n).onClick(); root.unmount(); }));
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
  const named = (label: string) => (n: any) => n.attributes['aria-label'] === label;
  const run = async (n: any, f: string, arg: unknown) => { await act(async () => { await props(n)[f](arg); }); await wait(50); };
  return {
    find, all: () => box.all() as any[], props, text: () => box.textContent as string,
    /** Presses a button even when it is greyed out, to show that the action itself refuses too. */
    press: async (label: string) => { await press(button(label)); await wait(50); },
    button: (label: string) => find(button(label)),
    byLabel: (label: string) => find(named(label)),
    show: (title: string) => press((n) => n.attributes.role === 'tab' && n.textContent === title),
    choose: async (label: string, value: string) => run(await find(named(label)), 'onChange', { target: { value } }),
    addElement: async (label: string) => { await press(button('+ Add element')); await press((n) => n.attributes.role === 'option' && n.textContent.startsWith(label)); },
    rename: async (name: string) => {
      await press(button('Page ▾'));
      const n = await find((x) => x.attributes.id === 'page-name');
      await act(async () => props(n).onFocus({ currentTarget: {} }));
      await run(n, 'onBlur', { target: { value: name } });
    },
    confirmDelete: async () => {
      const dialog = await find((n) => n.attributes.role === 'dialog' || n.attributes.role === 'alertdialog');
      await run(dialog.all().find(button('Delete page')), 'onClick', event);
    },
    outline: (count: number) => find((n) => n.nodeName === 'DIV' && n.textContent.startsWith(`Outline (${count})`)),
  };
}

/** A design from a newer version of Kaiju: it holds an element type this one does not know. */
const NEWER = JSON.stringify([{ id: 'a1', type: 'divider', props: {} }, { id: 'b2', type: 'hologram', props: { label: 'Orbit' } }]);

/**
 * A real, logged-in server holding an imported component with the pages "One" (unreadable) and "Two", and a second
 * component. `sent` lists every request that changes something.
 */
async function server(t: T) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const sent: { method: string; url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') sent.push({ method: init.method, url: String(url), body: String(init.body ?? '') });
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(async () => { pageSaves.forgetAnswers(); globalThis.fetch = realFetch; });

  const source = await api.create({ kind: 'project', data: { name: 'P' } });
  const made = await api.create({ kind: 'part', project_id: source.id, data: { name: 'AirPods' } });
  await api.create({ kind: 'part', project_id: source.id, data: { name: 'Case' } });
  for (const name of ['One', 'Two']) await api.create({ kind: 'page', project_id: source.id, data: { name, part_id: made.id, elements: '[]' } });
  const file = await (await app.request('/api/export', { headers: { ...from, cookie } })).json() as { entities: any[] };
  file.entities.find((e) => e.title === 'One').data.elements = NEWER;
  const [projectId] = store.import(file).projects;
  const project = store.get(projectId);
  const list = (kind: string) => store.list({ project_id: projectId, kind });
  const part = list('part').find((p) => p.title === 'AirPods')!;
  const other = list('part').find((p) => p.title === 'Case')!;
  const [one, two] = ['One', 'Two'].map((n) => list('page').find((p) => p.title === n)!);
  /** The stored text of a page, exactly as it is in the database. */
  const raw = (id: string) => (db.prepare('SELECT data FROM entities WHERE id = ?').get(id) as { data: string }).data;
  const elements = (id: string) => JSON.parse(raw(id)).elements as string;
  sent.length = 0;
  const writes = () => sent.filter((r) => r.body.includes('elements'));
  return { db, store, project, part, other, one, two, raw, elements, sent, writes, pages: () => list('page') };
}

const MESSAGE = /This page’s design could not be read\. Nothing was changed\.Update the planner, then reload this page\./;
const LEAK = /hologram|unknown type/;

test('an unreadable page says so instead of looking empty, and none of its actions sends its elements', async (t) => {
  const { project, part, other, one, raw, sent, writes, pages } = await server(t);
  const before = raw(one.id);
  const ui = await designer(t, project, part.id);
  assert.match(ui.text(), MESSAGE);
  assert.doesNotMatch(ui.text(), /Nothing on this page yet|Outline \(0\)/);
  assert.doesNotMatch(ui.text(), LEAK);

  assert.ok(!ui.all().some((n) => n.textContent === '+ Add element' || n.attributes['aria-label'] === 'Undo'), 'no way to add or undo');
  for (const key of ['z', 'y']) for (const f of [...listeners.get('keydown') ?? []]) await act(async () => (f as any)({ key, ctrlKey: true, target: null, preventDefault() {} }));

  await ui.press('Page ▾');
  assert.equal(ui.props(await ui.button('Duplicate page')).disabled, true);
  await ui.press('Duplicate page');
  assert.equal(ui.props(await ui.byLabel('Copy this page to another component')).disabled, true);
  await ui.choose('Copy this page to another component', other.id);
  await wait(700); // longer than the pause before a design is saved

  assert.deepEqual(sent, []);
  assert.deepEqual(writes(), []);
  assert.equal(raw(one.id), before);
  assert.equal(pages().length, 2);
});

test('copying elements onto an unreadable page says why and saves nothing', async (t) => {
  const { project, part, one, two, raw, writes, elements } = await server(t);
  const before = raw(one.id);
  const ui = await designer(t, project, part.id);
  await ui.show('Two');
  await ui.addElement('Separator line');
  await wait(700);
  assert.equal(parseElements(elements(two.id)).length, 1, 'a readable page still adds and saves an element');
  const count = writes().length;
  await ui.choose('Copy to another page', one.id);
  await wait(100);
  assert.match(ui.text(), /Nothing was copied\. The design of the page “One” could not be read, so it was not changed\. Update the planner/);
  assert.doesNotMatch(ui.text(), LEAK);
  assert.equal(writes().length, count);
  assert.equal(raw(one.id), before);
});

test('undo cannot write over a page that became unreadable, and a newer readable version brings editing back', async (t) => {
  const { db, store, project, part, two, raw, writes } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.show('Two');
  await ui.addElement('Separator line');
  await wait(700);
  const newer = (elements: string) => {
    const data = { ...JSON.parse(raw(two.id)), elements };
    const at = new Date(Date.parse(store.get(two.id).updated_at) + 1000).toISOString();
    db.prepare('UPDATE entities SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), at, two.id);
  };
  newer(NEWER);
  const before = raw(two.id), count = writes().length;
  await comeBack();
  assert.match(ui.text(), MESSAGE);
  assert.doesNotMatch(ui.text(), /You now see the newer version/);
  for (const f of [...listeners.get('keydown') ?? []]) await act(async () => (f as any)({ key: 'z', ctrlKey: true, target: null, preventDefault() {} }));
  await wait(700);
  assert.equal(writes().length, count);
  assert.equal(raw(two.id), before);

  newer(JSON.stringify([newEl('divider'), newEl('divider')]));
  await comeBack();
  await ui.outline(2);
  assert.doesNotMatch(ui.text(), MESSAGE);
  await ui.addElement('Separator line');
  await wait(700);
  assert.equal(parseElements(JSON.parse(raw(two.id)).elements).length, 3);
});

test('the written spec says the page could not be read, not that it is empty', async (t) => {
  const { project, part } = await server(t);
  let file: Blob | undefined;
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (b: Blob) => { file = b; return 'blob:spec'; };
  URL.revokeObjectURL = () => {};
  t.after(() => { Object.assign(URL, { createObjectURL, revokeObjectURL }); });
  const ui = await designer(t, project, part.id);
  for (const open of ['One', 'Two']) {
    await ui.show(open);
    await ui.press('Download as a file');
    const [, one, two] = (await file!.text()).split(/^## Page /m);
    assert.match(one, /One\n[\s\S]*could not be read[\s\S]*not an empty page/);
    assert.doesNotMatch(one, /_Empty\._/);
    assert.match(two, /_Empty\._/);
  }
});

test('an unreadable page can still be deleted after a rename that the planner refuses', async (t) => {
  const { project, part, one, raw, writes, pages } = await server(t);
  const before = raw(one.id);
  const ui = await designer(t, project, part.id);
  await ui.rename('Renamed');
  await ui.find((n) => n.textContent.startsWith('Could not rename the page “One”, and nothing was changed.'));
  assert.doesNotMatch(ui.text(), LEAK);
  assert.equal(raw(one.id), before);
  await ui.press('Delete page'); // the "Page" menu is still open from the rename
  await ui.confirmDelete();
  await ui.find((n) => n.attributes.role === 'tab' && n.textContent === 'Two' && n.attributes['aria-selected'] === 'true');
  assert.deepEqual(pages().map((p) => p.title), ['Two']);
  assert.deepEqual(writes(), []);
});

test('after a refused rename, a newer readable version still loads, and adding keeps what it holds', async (t) => {
  const { db, store, project, part, one, raw } = await server(t);
  const ui = await designer(t, project, part.id);
  await ui.rename('Renamed');
  await ui.find((n) => n.textContent.startsWith('Could not rename'));
  const data = { ...JSON.parse(raw(one.id)), elements: elements('divider', 'divider') };
  const at = new Date(Date.parse(store.get(one.id).updated_at) + 1000).toISOString();
  db.prepare('UPDATE entities SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), at, one.id);
  await comeBack();
  await ui.outline(2);
  await ui.addElement('Separator line');
  await wait(700);
  assert.equal(parseElements(JSON.parse(raw(one.id)).elements).length, 3);
});
