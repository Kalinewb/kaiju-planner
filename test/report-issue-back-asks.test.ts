// On a phone, Back on a half-filled "Report an issue" form asks before throwing the text away, and closes at once when nothing was typed.
// The whole app is drawn with its real router on a small browser history, against the real planner.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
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

type Listener = (e: any) => void;
function events() {
  const on = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, f: Listener) { if (!on.has(type)) on.set(type, new Set()); on.get(type)!.add(f); },
    removeEventListener(type: string, f: Listener) { on.get(type)?.delete(f); },
    fire(type: string, e: unknown) { for (const f of [...(on.get(type) ?? [])]) f(e); },
  };
}

/** The browser's address and history: Back and Forward arrive a moment later, with "popstate", as in a browser. */
const tab = events();
const location = { pathname: '/', search: '', hash: '', origin: 'http://planner', get href() { return this.origin + this.pathname + this.search + this.hash; } };
const entries: { state: unknown; url: string }[] = [{ state: null, url: '/' }];
let at = 0;
const show = () => { const u = new URL(entries[at].url, location.origin); Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash }); };
const history = {
  get state() { return entries[at].state; },
  pushState(state: unknown, _: string, url?: string) { entries.splice(at + 1, Infinity, { state, url: url ?? entries[at].url }); at++; show(); },
  replaceState(state: unknown, _: string, url?: string) { entries[at] = { state, url: url ?? entries[at].url }; show(); },
  go(delta: number) { setTimeout(() => { if (!entries[at + delta]) return; at += delta; show(); tab.fire('popstate', { state: entries[at].state }); }, 0); },
};

class Node_ extends FakeNode {
  contains(n: unknown) { return n === this || this.all().includes(n as Node_); }
  querySelector() { return null; }
  querySelectorAll(selector: string): FakeNode[] {
    if (!selector.includes('aria-modal')) return [];
    return this.all().filter((n) => n.attributes['aria-modal'] === 'true' && !(selector.includes(':not([data-menu])') && 'data-menu' in n.attributes));
  }
  getElementById() { return null; }
  scrollIntoView() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
page.documentElement = page.createElement('html'); page.documentElement.dataset = {};
page.body = page.createElement('body');
Object.assign(page, events());
const window_ = { document: page, location, history, HTMLIFrameElement: class {}, scrollTo() {}, ...tab };
page.defaultView = window_;
const stored = new Map<string, string>();
Object.assign(globalThis, {
  document: page, window: window_, location, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } },
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), // a phone
});

const db = openDb(':memory:');
const store = new Store(db);
const auth = new Auth(db);
auth.setPassword('correct horse battery');
const app = createApp({ store, auth, trustProxy: true });
const pid = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Shed' } });
const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'Lock the gate', part_id: part.id } });
store.create({ kind: 'issue', project_id: pid, data: { name: 'Gate squeaks', part_id: part.id } });

const realFetch = globalThis.fetch;
let box: any, unmount: () => Promise<void>;
const wait = (ms = 30) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
const all = (): any[] => box.all();
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const find = (what: (n: any) => boolean) => all().find(what);
/** Waits for what the screen is still reading from the planner. */
async function see(what: (n: any) => boolean, name: string): Promise<any> {
  for (let i = 0; i < 100 && !find(what); i++) await wait(10);
  const n = find(what); assert.ok(n, `not on screen: ${name}`); return n;
}
const dialog = (label: string) => find((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === label);
const searchOpen = () => !!dialog('Search');
const formOpen = () => !!dialog('Report an issue');
const field = (name: string) => find((n) => (n.nodeName === 'INPUT' || n.nodeName === 'TEXTAREA') && n.attributes['aria-label'] === name);

const event = () => ({ button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, nativeEvent: {}, currentTarget: { getAttribute: () => null } });
async function press(what: (n: any) => boolean, name: string) {
  const n = await see(what, name);
  await act(async () => props(n).onClick(event()));
  await wait();
}
const button = (label: string) => press((n) => n.nodeName === 'BUTTON' && n.textContent === label, label);
const link = (href: string) => press((n) => n.nodeName === 'A' && n.attributes.href === href, href);
const back = async () => { await act(async () => history.go(-1)); await wait(); await wait(); };
const escape = async () => {
  const search = dialog('Search');
  await act(async () => { if (search) props(search).onKeyDown({ ...event(), key: 'Escape' }); else tab.fire('keydown', { ...event(), key: 'Escape' }); });
  await wait();
};
const openSearch = () => press((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === 'Search everything', 'Search button');
const openIssue = () => press((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Gate squeaks') && !n.attributes.role, 'the issue in the list');
async function pick(text: string, title: string) {
  await openSearch();
  await act(async () => props(field('Search everything')).onChange({ target: { value: text } }));
  const row = (n: any) => n.nodeName === 'BUTTON' && n.parentNode?.attributes.role === 'option' && n.textContent.startsWith(title);
  await press(row, `search result ${title}`);
}

const dashboard = `/p/${pid}`, issues = `/p/${pid}/issues`;
/** From the Dashboard to the Issues list, as on the phone. */
async function toIssues() {
  if (location.pathname !== dashboard) await link(dashboard);
  await link(issues);
  await see((n) => n.nodeName === 'H1' && n.textContent === 'Issues', 'the Issues page');
}

before(async () => {
  const login = await app.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'correct horse battery' }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' } });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...init.headers as Record<string, string>, cookie, 'x-forwarded-for': '192.168.1.5' } })) as typeof fetch;
  history.replaceState(null, '', dashboard);
  // Loaded only now, because React looks for the page as it loads.
  const { createRoot } = await import('react-dom/client');
  const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
  const { BrowserRouter } = await load('router.tsx');
  const { App } = await load('App.tsx');
  box = page.createElement('div');
  const root = createRoot(box);
  unmount = async () => { await act(async () => root.unmount()); };
  await act(async () => root.render(createElement(BrowserRouter, null, createElement(App))));
  await wait();
});
after(async () => { await unmount(); globalThis.fetch = realFetch; });

const question = () => dialog('Discard unsaved changes?');
const typeTitle = async (text: string) => {
  const input = await see((n) => n.nodeName === 'INPUT' && n.attributes.id === 'f-name', 'the title box');
  await act(async () => props(input).onChange({ target: { value: text } }));
  return input;
};
const report = () => press((n) => n.nodeName === 'BUTTON' && n.textContent === 'Report an issue', 'Report an issue');

test('Back on a form with nothing typed closes it at once', async () => {
  await toIssues();
  await report();
  assert.equal(formOpen(), true);
  await back();
  assert.deepEqual([formOpen(), !!question(), location.pathname], [false, false, issues]);
  await back();
  assert.equal(location.pathname, dashboard);
});

test('Back on a half-filled form asks first; staying keeps the form and the text', async () => {
  await toIssues();
  await report();
  const input = await typeTitle('The latch sticks');
  await back();
  assert.ok(question(), 'the unsaved-changes question');
  assert.equal(formOpen(), true);
  await button('Keep editing');
  assert.deepEqual([!!question(), formOpen(), location.pathname, props(input).value], [false, true, issues, 'The latch sticks']);
  // Back on the question answers it like Escape: stay.
  await back();
  assert.ok(question());
  await back();
  assert.deepEqual([!!question(), formOpen(), location.pathname, props(input).value], [false, true, issues, 'The latch sticks']);
  await back();
  await button('Discard changes');
});

test('Back on a half-filled form, then "Discard changes", closes it and stays on the list', async () => {
  await toIssues();
  await report();
  await typeTitle('The latch sticks');
  await back();
  await button('Discard changes');
  assert.deepEqual([formOpen(), !!question(), location.pathname], [false, false, issues]);
  await back();
  assert.equal(location.pathname, dashboard);
});

test('the same on a component page, where the button is in the page header', async () => {
  const partPage = `/p/${pid}/n/${part.id}`;
  await link(partPage);
  await see((n) => n.nodeName === 'BUTTON' && n.textContent === 'Report an issue', 'the button');
  await report();
  assert.equal(formOpen(), true);
  await back();
  assert.deepEqual([formOpen(), location.pathname], [false, partPage]);
  await report();
  const input = await typeTitle('The latch sticks');
  await back();
  assert.ok(question(), 'the unsaved-changes question');
  await button('Keep editing');
  assert.deepEqual([!!question(), formOpen(), location.pathname, props(input).value], [false, true, partPage, 'The latch sticks']);
  await back();
  await button('Discard changes');
  assert.deepEqual([formOpen(), location.pathname], [false, partPage]);
});

test('the same on a feature page, with the button named "Report an issue with this"', async () => {
  const featurePage = `/p/${pid}/features/${feature.id}`;
  await link(dashboard);
  await link(`/p/${pid}/features`);
  await link(featurePage);
  await see((n) => n.nodeName === 'H1' || n.nodeName === 'H2', 'the page');
  const open = () => press((n) => n.nodeName === 'BUTTON' && n.textContent === 'Report an issue with this', 'the button');
  await open();
  assert.equal(formOpen(), true);
  await back();
  assert.deepEqual([formOpen(), location.pathname], [false, featurePage]);
  await open();
  const input = await typeTitle('The latch sticks');
  await back();
  assert.ok(question(), 'the unsaved-changes question');
  await button('Keep editing');
  assert.deepEqual([!!question(), formOpen(), props(input).value], [false, true, 'The latch sticks']);
  await back();
  await button('Discard changes');
  assert.deepEqual([formOpen(), location.pathname], [false, featurePage]);
});

test('text typed only in the problem box counts too', async () => {
  await toIssues();
  await report();
  const box = await see((n) => n.nodeName === 'TEXTAREA' && n.attributes.id === 'f-problem', 'the problem box');
  await act(async () => props(box).onChange({ target: { value: 'It squeaks' } }));
  await back();
  assert.ok(question(), 'the unsaved-changes question');
  await button('Discard changes');
  assert.equal(formOpen(), false);
});
