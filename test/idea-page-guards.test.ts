// New idea page guards: leaving words that are only on the screen asks first, the lost-share screen has a way on with the switch off,
// the project Change button is a full touch target, and the empty page says what it is for.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.querySelector = () => null;
doc.body = doc.createElement('body');
doc.documentElement = doc.createElement('html');
doc.documentElement.dataset = {};
const location = { href: '/idea', reload() {} };
const stored = new Map<string, string>(); const session = new Map<string, string>();
const area = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) });
Object.assign(globalThis, {
  document: doc, location, IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  window: { document: doc, location, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {} },
});
Object.defineProperty(globalThis, 'localStorage', { value: area(stored), configurable: true });
Object.defineProperty(globalThis, 'sessionStorage', { value: area(session), configurable: true });

const appFile: string = '../web/src/App.tsx';
const { App } = await import(appFile);
const { pickUp, clearShare } = await import('../web/src/share-slot.ts');
const { rememberProject } = await import('../web/src/idea-box.ts');
const { connection } = await import('../web/src/connection.ts');
const { unsaved } = await import('../web/src/unsaved.ts');

const PASSWORD = 'correct horse battery';
const SLOT = 'kaiju-share';
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const rack = { title: 'Spice rack', text: 'Worth a look', url: 'https://example.com/rack' };

/** Puts shared words where the entry script leaves them. */
const share = (words: { title?: string; text?: string; url?: string } = rack, at = Date.now()) => stored.set(SLOT, JSON.stringify({ title: '', text: '', url: '', ...words, at }));

interface Options {
  /** The switch. */
  on?: boolean; projects?: string[]; address?: string; loggedIn?: boolean; before?: (ids: string[]) => void;
  /** Holds back the answer about the switches until `release()` is called. */
  holdSwitches?: boolean;
  /** The switches cannot be read: the planner answers with an error. */
  failSwitches?: boolean;
}

/** The app over a real planner, at `address`. Device storage is not emptied: a test that wants it empty calls reset(). */
async function open(t: TestContext, { on = true, projects = ['Garden'], address = '/idea?from=share-kept', loggedIn = true, before, holdSwitches = false, failSwitches = false }: Options = {}) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword(PASSWORD);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: PASSWORD }) });
  let cookie = loggedIn ? login.headers.get('set-cookie')!.split(';')[0] : '';
  saveExperimentalSettings(store.db, { share_to: on });
  const made = projects.map((name) => store.create({ kind: 'project', data: { name } }));
  before?.(made.map((m) => m.id));
  const asked: string[] = []; const state = { down: false, refuse: false };
  let release = () => {}; const held = new Promise<void>((done) => { release = done; });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${url}`);
    if (state.down && init.method === 'POST' && url.includes('/api/entities')) throw new TypeError('fetch failed');
    if (state.refuse && init.method === 'POST' && url.includes('/api/entities')) return new Response(JSON.stringify({ error: 'The name is too long.' }), { status: 400 });
    if (holdSwitches && url.includes('/api/experimental')) await held;
    if (failSwitches && url.includes('/api/experimental')) return new Response(JSON.stringify({ error: 'Something went wrong.' }), { status: 500 });
    const r = await app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, ...(cookie ? { cookie } : {}) } });
    if (url.includes('/api/auth/login') && r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie')!.split(';')[0];
    return r;
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '*', element: createElement(App) }], { initialEntries: [address] });
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; connection.report(true); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const until = async (done: () => unknown, what = 'the screen') => {
    for (let i = 0; i < 300; i++) { if (done()) return; await settle(); }
    assert.fail(`${what} never came: ${box.textContent}`);
  };
  const find = (name: string, test: (n: FakeNode) => boolean = () => true) => box.all().find((n) => n.nodeName === name && test(n));
  const button = (text: string) => find('BUTTON', (n) => n.textContent === text || n.textContent === `${text}Copied`) ?? find('A', (n) => n.textContent === text);
  const name = () => find('INPUT', (n) => n.attributes.id?.endsWith('-name'));
  const details = () => find('TEXTAREA', (n) => n.attributes.id?.endsWith('-details'));
  const form = () => find('FORM', (n) => n.attributes['aria-label'] === 'New idea');
  const type = async (field: FakeNode, text: string) => { await act(async () => props(field).onChange({ target: { value: text } })); };
  const submit = () => act(async () => { props(form()!).onSubmit({ preventDefault() {} }); });
  const click = (n: FakeNode) => act(async () => { props(n).onClick({ preventDefault() {}, button: 0, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, currentTarget: n }); });
  const ideas = () => store.list({ kind: 'feature' });
  return { box, store, until, find, button, name, details, form, type, submit, click, ideas };
}

const reset = () => { clearShare(); stored.clear(); session.clear(); connection.report(true); };
const loaded = (s: Awaited<ReturnType<typeof open>>) => s.until(() => s.form(), 'the New idea page');
const cls = (n: FakeNode) => String(props(n).className ?? '');

/** Words that arrive while storage refuses them: shown from memory only. */
function unkept(t: TestContext) {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem() { throw new Error('full'); }, removeItem() {} }, configurable: true });
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { value: area(stored), configurable: true }); });
  const worker = { ready: Promise.resolve({}), controller: { postMessage: () => queueMicrotask(() => listeners.forEach((f) => f({ data: { type: 'share', ...rack } }))) },
    addEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.add(f); }, removeEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.delete(f); } };
  const listeners = new Set<(e: { data: unknown }) => void>();
  return pickUp({ worker: worker as any, replace: () => {} });
}

test('New idea: words only on the screen are guarded until saved, discarded or another is written', async (t) => {
  for (const leave of ['Save idea', 'Discard']) {
    reset();
    assert.equal(await unkept(t), 'unkept');
    const s = await open(t);
    await loaded(s);
    assert.match(s.box.textContent, /could not keep these words/);
    assert.equal(unsaved.typed(), true, 'words only on the screen are guarded');
    if (leave === 'Save idea') await s.submit(); else await s.click(s.button(leave)!);
    await s.until(() => !unsaved.typed(), 'the guard off');
    if (leave === 'Save idea') {
      await s.until(() => s.button('Write another'), 'the saved page');
      await s.click(s.button('Write another')!);
      assert.equal(unsaved.typed(), false, 'after Write another');
    }
  }
});

test('New idea: kept words with nothing typed are not guarded', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  assert.equal(unsaved.typed(), false);
  await s.type(s.name()!, 'Changed');
  assert.equal(unsaved.typed(), true);
});

test('New idea: the lost-share screen sends the person to Settings with the switch off, and to a blank page with it on', async (t) => {
  reset();
  const off = await open(t, { on: false, address: '/idea?from=share-lost' });
  await off.until(() => off.box.textContent.includes('could not pick up'), 'the sentence');
  const go = off.button('Go to Settings');
  assert.ok(go, 'a way on');
  assert.match(String(props(go).to ?? go.attributes.href), /^\/settings/);
  assert.equal(off.button('Write an idea here'), undefined);
  const on = await open(t, { address: '/idea?from=share-lost' });
  await on.until(() => on.box.textContent.includes('could not pick up'), 'the sentence');
  assert.ok(on.button('Write an idea here'));
  assert.equal(on.button('Go to Settings'), undefined);
});

test('New idea: the project Change button is a 44 px touch target', async (t) => {
  reset(); share();
  const s = await open(t, { projects: ['Garden', 'Kitchen'], before: (ids) => rememberProject(ids[0]) });
  await loaded(s);
  await s.until(() => s.button('Change'), 'the Change button');
  const c = cls(s.button('Change')!);
  assert.match(c, /(^|\s)min-w-11(\s|$)/);
  assert.match(c, /(^|\s)min-h-11(\s|$)/);
  assert.match(c, /(^|\s)px-([3-9]|\d\d)(\s|$)/);
});

test('New idea: the empty page says what it is for, and shared words do not', async (t) => {
  reset();
  const sentence = 'Write down an idea. It is saved in the project you choose, and you can turn it into a feature later.';
  const empty = await open(t, { address: '/idea' });
  await loaded(empty);
  assert.ok(empty.box.textContent.includes(sentence));
  reset(); share();
  const shared = await open(t);
  await loaded(shared);
  assert.ok(!shared.box.textContent.includes(sentence));
});
