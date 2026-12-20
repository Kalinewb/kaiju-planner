// The New idea page ("Send to Kaiju from other apps"): shared words are filled in, nothing is sent until "Save idea" is
// pressed, the idea keeps its details, and every way it can go wrong keeps the words. The whole app is drawn by React into a
// stand-in page, over a real planner that holds its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const { readShare, pickUp, clearShare } = await import('../web/src/share-slot.ts');
const { readNotes, removeNote } = await import('../web/src/held-notes.ts');
const { lastProject, rememberProject } = await import('../web/src/idea-box.ts');
const { connection } = await import('../web/src/connection.ts');
const { unsaved } = await import('../web/src/unsaved.ts');
const { LOST_SHARE } = await import('../web/src/idea-page.tsx');
const { saveIdea } = await import('../web/src/save-idea.ts');

const PASSWORD = 'correct horse battery';
const SLOT = 'kaiju-share';
const NOT_FOUND = 'This page does not exist';
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const rack = { title: 'Spice rack', text: 'Worth a look', url: 'https://example.com/rack' };
const RACK_DETAILS = 'Spice rack\n\nWorth a look\n\nhttps://example.com/rack';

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
  const at = () => router.state.location.pathname + router.state.location.search;
  const ideas = () => store.list({ kind: 'feature' });
  const posts = () => asked.filter((a) => a.startsWith('POST') && a.includes('/api/entities'));
  return { box, store, made, asked, state, until, find, button, name, details, form, type, submit, click, at, ideas, posts, release, router };
}

const reset = () => { clearShare(); stored.clear(); session.clear(); connection.report(true); };
const loaded = (s: Awaited<ReturnType<typeof open>>) => s.until(() => s.form(), 'the New idea page');

test('New idea: shared words are filled in, and nothing is sent to the planner before the press', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.match(s.box.textContent, /It goes to Garden\./);
  assert.match(s.box.textContent, /Until you save or discard it, this stays on this device, and anyone using it can see it\./);
  assert.ok(s.button('Save idea') && s.button('Discard'));
  assert.equal(doc.title, 'New idea · Kaiju Planner');
  await settle();
  assert.deepEqual(s.asked.filter((a) => !a.startsWith('GET')), [], 'nothing but reading before the press');
  assert.equal(s.ideas().length, 0);
  assert.ok(readShare(), 'the words are still waiting on this device');
});

test('New idea: no Details box when the words are only a name', async (t) => {
  reset(); share({ title: 'Spice rack' });
  const s = await open(t);
  await loaded(s);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.equal(s.details(), undefined);
});

test('New idea: Save idea makes one idea with its details, and clears the words and the address', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  await act(async () => { props(s.form()!).onSubmit({ preventDefault() {} }); props(s.form()!).onSubmit({ preventDefault() {} }); }); // a double press
  await s.until(() => s.box.textContent.includes('Saved in Garden.'), 'the saved message');
  assert.equal(s.posts().length, 1, 'one request');
  const saved = s.ideas();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'Spice rack');
  assert.equal(saved[0].status, 'Idea');
  assert.equal(saved[0].data.description, RACK_DETAILS);
  assert.equal(stored.has(SLOT), false, 'the words are gone from this device');
  assert.equal(s.at(), '/idea');
  assert.equal(readNotes().notes.length, 0);
  assert.equal(lastProject(), s.made[0].id);
  const link = s.button('Open')!;
  assert.equal(props(link).to ?? link.attributes.href, `/p/${s.made[0].id}/features/${saved[0].id}`);
  assert.equal(unsaved.typed(), false, 'nothing is left to ask about');
  // Write another starts an empty page, with no words from before.
  await s.click(s.button('Write another')!);
  assert.equal(props(s.name()!).value, '');
  assert.equal(s.details(), undefined);
  assert.equal(s.ideas().length, 1);
});

test('New idea: a reload after saving finds nothing to save again', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  await s.submit();
  await s.until(() => s.box.textContent.includes('Saved in Garden.'));
  const again = await open(t, { address: s.at() });
  await again.until(() => again.form(), 'the empty page');
  assert.equal(props(again.name()!).value, '');
  assert.equal(again.ideas().length, 0);
});

test('New idea: an edited name and details are what is saved', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  await s.type(s.name()!, 'Wall spice rack');
  await s.type(s.details()!, 'Fits twelve jars');
  assert.equal(unsaved.typed(), true, 'typed text is guarded');
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].title, 'Wall spice rack');
  assert.equal(s.ideas()[0].data.description, 'Fits twelve jars');
});

test('New idea: the project is the one used last, the only one, or asked for once', async (t) => {
  // Used last.
  reset(); share();
  const last = await open(t, { projects: ['Garden', 'Harbour'], before: (ids) => rememberProject(ids[1]) });
  await loaded(last);
  assert.match(last.box.textContent, /It goes to Harbour\./);
  assert.equal(last.find('SELECT'), undefined, 'no question');
  await last.submit();
  await last.until(() => last.ideas().length === 1);
  assert.equal(last.ideas()[0].project_id, last.made[1].id);

  // The only one.
  reset(); share();
  const only = await open(t);
  await loaded(only);
  assert.equal(only.find('SELECT'), undefined);
  assert.equal(only.button('Change'), undefined);

  // Several, none chosen yet: nothing is saved until one is chosen, and the words stay.
  reset(); share();
  const many = await open(t, { projects: ['Garden', 'Harbour'] });
  await loaded(many);
  assert.match(many.box.textContent, /Choose a project for this idea/);
  await many.submit();
  assert.equal(many.ideas().length, 0);
  assert.match(many.box.textContent, /Choose which project this idea is for/);
  assert.equal(props(many.name()!).value, 'Spice rack');
  await act(async () => props(many.find('SELECT')!).onChange({ target: { value: many.made[0].id } }));
  assert.equal(lastProject(), many.made[0].id);
  await many.submit();
  await many.until(() => many.ideas().length === 1);
  assert.equal(many.ideas()[0].project_id, many.made[0].id);
});

test('New idea: with no project the words stay, with a Copy button and a link to New project', async (t) => {
  reset(); share();
  const s = await open(t, { projects: [] });
  await loaded(s);
  assert.match(s.box.textContent, /no projects yet/);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.ok(s.button('Copy'), 'a Copy button');
  const link = s.find('A', (n) => n.textContent === 'New project');
  assert.ok(link);
  assert.equal(props(link).to ?? link.attributes.href, '/projects/new');
  assert.equal(s.button('Save idea'), undefined);
  assert.ok(readShare(), 'the slot stays');
});

test('New idea: logging in first keeps the words, and the page is there after logging in', async (t) => {
  reset(); share();
  const s = await open(t, { loggedIn: false });
  await s.until(() => s.box.textContent.includes('Log in to continue'), 'the login screen');
  assert.equal(s.form()?.attributes['aria-label'], undefined);
  assert.ok(stored.has(SLOT), 'the words wait on this device while logged out');
  const password = s.find('INPUT', (n) => n.attributes.id === 'pw')!;
  await act(async () => props(password).onChange({ target: { value: PASSWORD } }));
  await act(async () => { props(s.find('FORM')!).onSubmit({ preventDefault() {} }); });
  await s.until(() => s.name(), 'the New idea page after logging in');
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.equal(s.ideas().length, 0, 'logging in saves nothing');
});

test('New idea: a reload keeps the words', async (t) => {
  reset(); share();
  const first = await open(t);
  await loaded(first);
  await first.type(first.name()!, 'Changed but not saved');
  const second = await open(t, { address: first.at() });
  await loaded(second);
  assert.equal(props(second.name()!).value, 'Spice rack');
  assert.ok(readShare());
});

test('New idea: while the switches load there is no "does not exist"; then, with the switch off and no words, there is', async (t) => {
  reset();
  const s = await open(t, { on: false, holdSwitches: true, address: '/idea' });
  await settle(); await settle();
  assert.match(s.box.textContent, /Loading…/);
  assert.ok(!s.box.textContent.includes(NOT_FOUND), 'never a flash of "does not exist"');
  s.release();
  await s.until(() => s.box.textContent.includes(NOT_FOUND), 'the not found page');
  assert.equal(s.form(), undefined);
});

test('New idea: no words and the switch on is an empty page, with no Details box', async (t) => {
  reset();
  const s = await open(t, { address: '/idea' });
  await loaded(s);
  assert.equal(props(s.name()!).value, '');
  assert.equal(s.details(), undefined);
  assert.equal(s.find('P', (n) => n.textContent.includes('stays on this device')), undefined, 'no words, so nothing is kept');
  assert.ok(!s.box.textContent.includes(NOT_FOUND));
  // What is typed is guarded, and saves as an idea with a name only.
  await s.type(s.name()!, 'A wind chime');
  assert.equal(unsaved.typed(), true);
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].title, 'A wind chime');
  assert.equal(s.ideas()[0].data.description ?? '', '');
});

test('New idea: with the switch off, shared words are still shown, with a note, and can be saved', async (t) => {
  reset(); share();
  const s = await open(t, { on: false });
  await loaded(s);
  await s.until(() => s.box.textContent.includes('turned off in Settings'), 'the note');
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.ok(!s.box.textContent.includes(NOT_FOUND));
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].data.description, RACK_DETAILS);
});

test('New idea: Discard clears the words and the address and says nothing was saved', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  await s.click(s.button('Discard')!);
  assert.equal(stored.has(SLOT), false);
  assert.equal(s.at(), '/idea');
  assert.match(s.box.textContent, /Discarded\. Nothing was saved\./);
  assert.equal(props(s.name()!).value, '');
  assert.equal(s.ideas().length, 0);
  assert.equal(s.posts().length, 0);
  assert.equal(unsaved.typed(), false);
});

test('New idea: Discard with the switch off does not turn into "does not exist"', async (t) => {
  reset(); share();
  const s = await open(t, { on: false });
  await loaded(s);
  await s.click(s.button('Discard')!);
  assert.match(s.box.textContent, /Discarded\. Nothing was saved\./);
  assert.ok(!s.box.textContent.includes(NOT_FOUND));
});

test('New idea: a lost connection keeps the idea and its details on this device', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  s.state.down = true;
  await s.submit();
  await s.until(() => s.box.textContent.includes('kept on this device'), 'the kept message');
  assert.match(s.box.textContent, /waiting to be added to Garden/);
  const { notes } = readNotes();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, 'Spice rack');
  assert.equal(notes[0].details, RACK_DETAILS);
  assert.equal(notes[0].project_id, s.made[0].id);
  assert.equal(stored.has(SLOT), false, 'the note holds the words now');
  assert.equal(s.at(), '/idea');
  assert.equal(s.ideas().length, 0);
  removeNote(notes[0].id);
});

test('New idea: a share too long to keep without a connection says so, and the words stay on the page and in the slot', async (t) => {
  reset();
  share({ title: 'Long read', text: 'word '.repeat(500) });
  const s = await open(t);
  await loaded(s);
  s.state.down = true;
  await s.submit();
  const alert = await (async () => { await s.until(() => s.find('P', (n) => n.attributes.role === 'alert' && n.textContent.includes('too long')), 'the too long message'); return s.find('P', (n) => n.attributes.role === 'alert')!; })();
  assert.match(alert.textContent, /Not saved: there is no connection to your planner\. This is too long to keep here \(more than 2,000 characters\)\./);
  assert.equal(props(s.name()!).value, 'Long read');
  assert.ok((props(s.details()!).value as string).startsWith('Long read'));
  assert.ok(readShare(), 'the words are still in the slot');
  assert.equal(readNotes().notes.length, 0);
  // With a connection again the same words save.
  s.state.down = false;
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(stored.has(SLOT), false);
});

test('saveIdea: details of only spaces or line breaks are no details, saved or kept', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  const garden = { id: s.made[0].id, title: 'Garden' };
  const saved = await saveIdea(garden, 'Shelf', '\n  \n');
  assert.equal(saved.how, 'saved');
  assert.equal(s.ideas()[0].data.description ?? '', '', 'no description from blank details');
  s.state.down = true;
  assert.equal((await saveIdea(garden, 'Hook', ' \n')).how, 'kept');
  const { notes } = readNotes();
  assert.equal(notes.length, 1);
  assert.equal('details' in notes[0], false, 'the kept note has no details');
  removeNote(notes[0].id);
});

test('New idea: a refusal from the planner keeps the words and says what to do', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  s.state.refuse = true;
  await s.submit();
  const alert = s.find('P', (n) => n.attributes.role === 'alert');
  assert.ok(alert, s.box.textContent);
  assert.match(alert.textContent, /Not saved\. The name is too long\. Your words are still here: press Save idea to try again\./);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.ok(readShare());
  assert.equal(readNotes().notes.length, 0, 'a refusal is not kept as if the planner was away');
  assert.equal(s.ideas().length, 0);
});

test('New idea: a blank name cannot be saved', async (t) => {
  reset(); share();
  const s = await open(t);
  await loaded(s);
  await s.type(s.name()!, '   ');
  assert.equal(props(s.button('Save idea')!).disabled, true);
  await s.submit();
  assert.equal(s.posts().length, 0);
});

test('New idea: shared words that could not be kept on this device are said to be only on the screen', async (t) => {
  reset();
  // The words arrive, but storage refuses them: they are shown from memory.
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem() { throw new Error('full'); }, removeItem() {} }, configurable: true });
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { value: area(stored), configurable: true }); });
  const worker = answerer({ type: 'share', ...rack });
  assert.equal(await pickUp({ worker: worker.worker, replace: () => {} }), 'unkept');
  const s = await open(t);
  await loaded(s);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.match(s.box.textContent, /This device could not keep these words/);
  assert.ok(!s.box.textContent.includes('this stays on this device'));
});

/** A service worker container that answers the page's question with `reply`, when `answer()` is called. */
function answerer(reply: unknown | null) {
  const listeners = new Set<(e: { data: unknown }) => void>();
  const answer = (r: unknown = reply) => listeners.forEach((f) => f({ data: r }));
  const worker = {
    ready: Promise.resolve({}),
    controller: { postMessage: () => { if (reply !== null) queueMicrotask(() => answer()); } },
    addEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.add(f); },
    removeEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.delete(f); },
  };
  return { worker: worker as unknown as NonNullable<Parameters<typeof pickUp>[0]>['worker'], answer };
}
function timer() {
  const waiting: (() => void)[] = [];
  return { later: (fn: () => void) => { waiting.push(fn); return () => { waiting.length = 0; }; }, fire: () => waiting.splice(0).forEach((f) => f()) };
}

test('New idea: a share that is lost on the way shows the sentence, also when it is lost after the page has drawn', async (t) => {
  reset();
  const clock = timer();
  const picking = pickUp({ worker: answerer(null).worker, later: clock.later });
  const s = await open(t, { address: '/idea?from=share' });
  await settle(); await settle();
  assert.match(s.box.textContent, /Loading…/, 'waiting for the worker');
  assert.ok(!s.box.textContent.includes(NOT_FOUND) && !s.box.textContent.includes(LOST_SHARE));
  await act(async () => { clock.fire(); await picking; });
  await s.until(() => s.box.textContent.includes(LOST_SHARE), 'the lost share sentence');
  assert.equal(s.form(), undefined);
  assert.ok(!s.box.textContent.includes(NOT_FOUND));
  assert.equal(s.ideas().length, 0);
});

test('New idea: a share that arrives after the page has drawn fills the page', async (t) => {
  reset();
  const clock = timer(); const w = answerer(null);
  const picking = pickUp({ worker: w.worker, later: clock.later, replace: () => {} });
  const s = await open(t, { address: '/idea?from=share' });
  await settle(); await settle();
  assert.match(s.box.textContent, /Loading…/);
  await act(async () => { w.answer({ type: 'share', ...rack }); await picking; });
  await loaded(s);
  assert.equal(props(s.name()!).value, 'Spice rack');
});

test('New idea: from=share-lost shows the sentence, even with the switch off', async (t) => {
  reset();
  for (const on of [true, false]) {
    const s = await open(t, { on, address: '/idea?from=share-lost' });
    await s.until(() => s.box.textContent.includes(LOST_SHARE), 'the sentence');
    assert.equal(LOST_SHARE, 'Kaiju could not pick up what you shared. Open Kaiju once while connected, then share again.');
    assert.ok(!s.box.textContent.includes(NOT_FOUND));
  }
});

test('New idea: words that arrive while something is typed do not bring old typing back into the name', async (t) => {
  reset();
  const s = await open(t, { address: '/idea' });
  await loaded(s);
  await s.type(s.name()!, 'Spice rack');
  const w = answerer({ type: 'share', title: 'Hammock', text: 'For the garden', url: '' });
  await act(async () => { await pickUp({ worker: w.worker, replace: () => {} }); });
  await s.until(() => props(s.details() ?? ({} as FakeNode))?.value, 'the new words');
  assert.equal(props(s.name()!).value, 'Hammock');
  await s.type(s.details()!, 'Hammock\n\nFor the garden, near the pond');
  assert.equal(props(s.name()!).value, 'Hammock', 'typing in Details leaves the name alone');
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].title, 'Hammock');
});

test('New idea: the page is loaded on demand, so its words are not in the entry script', async () => {
  const root = join(import.meta.dirname, '..');
  const MARKER = 'Kaiju could not pick up what you shared';
  assert.ok(readFileSync(join(root, 'web/src/idea-page.tsx'), 'utf8').includes(MARKER), 'the marker is no longer in idea-page.tsx; choose another');
  const app = readFileSync(join(root, 'web/src/App.tsx'), 'utf8');
  assert.ok(/lazyPage\(\(\) => import\('\.\/idea-page\.tsx'\), 'IdeaPage'\)/.test(app), 'the page is loaded with lazyPage');
  assert.ok(!/^import .*idea-page/m.test(app), 'App.tsx does not import the page');
  // The built entry script, as the first-screen tests build it.
  const out = mkdtempSync(join(tmpdir(), 'kaiju-idea-'));
  try {
    const built = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir'], { cwd: root, encoding: 'utf8' });
    assert.equal(built.status, 0, `the build failed:\n${built.stdout}\n${built.stderr}`);
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const tag = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).find((x) => /\stype="module"/.test(x));
    const entry = /\ssrc="\/?([^"]+)"/.exec(tag ?? '')?.[1];
    assert.ok(entry, 'index.html names no module script');
    assert.ok(!readFileSync(join(out, entry), 'utf8').includes(MARKER), 'the New idea page is in the entry script');
    const others = (await import('node:fs')).readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js') && `assets/${f}` !== entry);
    assert.ok(others.some((f) => readFileSync(join(out, 'assets', f), 'utf8').includes(MARKER)), 'the New idea page is in no script at all');
  } finally { rmSync(out, { recursive: true, force: true }); }
});

/** Catches what a Copy button puts on the clipboard. */
function clipboard(t: TestContext) {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { copied.push(text); } }, configurable: true });
  t.after(() => { delete (navigator as { clipboard?: unknown }).clipboard; });
  return copied;
}

/** A Copy button sits beside Save idea and Discard, and copies every shared word. */
async function copiesEverything(s: Awaited<ReturnType<typeof open>>, copied: string[]) {
  const copy = s.button('Copy');
  assert.ok(copy, `a Copy button next to the sentence: ${s.box.textContent}`);
  const row = copy.parentNode as FakeNode;
  assert.ok(row.all().some((n) => n.nodeName === 'BUTTON' && n.textContent === 'Save idea'), 'Copy is in the normal form, beside Save idea');
  assert.ok(row.all().some((n) => n.nodeName === 'BUTTON' && n.textContent === 'Discard'), 'and beside Discard');
  assert.match(copy.attributes.class ?? '', /min-h-11/, 'a touch target of 44 px');
  await s.click(copy);
  await s.until(() => copied.length === 1, 'the copy');
  assert.equal(copied[0], RACK_DETAILS, 'everything shared, word for word');
}

test('New idea: words this device could not keep get a Copy button in the normal form, with one project or several', async (t) => {
  for (const projects of [['Garden'], ['Garden', 'Harbour']]) {
    reset();
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem() { throw new Error('full'); }, removeItem() {} }, configurable: true });
    t.after(() => { Object.defineProperty(globalThis, 'localStorage', { value: area(stored), configurable: true }); });
    const copied = clipboard(t);
    assert.equal(await pickUp({ worker: answerer({ type: 'share', ...rack }).worker, replace: () => {} }), 'unkept');
    const s = await open(t, { projects, before: (ids) => rememberProject(ids[0]) });
    await loaded(s);
    await s.until(() => s.button('Save idea'), 'the normal form');
    assert.match(s.box.textContent, /They are only on this screen, so copy them before you leave\./);
    await copiesEverything(s, copied);
    assert.equal(s.ideas().length, 0, 'copying saves nothing');
    Object.defineProperty(globalThis, 'localStorage', { value: area(stored), configurable: true });
  }
});

test('New idea: with the switch off, shared words get a Copy button that copies them all', async (t) => {
  reset(); share();
  const copied = clipboard(t);
  const s = await open(t, { on: false });
  await loaded(s);
  await s.until(() => s.box.textContent.includes('You can still save, copy or discard these words.'), 'the note');
  await s.until(() => s.button('Save idea'), 'the normal form');
  await copiesEverything(s, copied);
  assert.ok(readShare(), 'copying leaves the words on this device');
});

test('New idea: Copy copies a typed name too, when the details do not start with it', async (t) => {
  reset(); share();
  const copied = clipboard(t);
  const s = await open(t, { on: false });
  await loaded(s);
  await s.type(s.name()!, 'Wall rack');
  await s.click(s.button('Copy')!);
  await s.until(() => copied.length === 1, 'the copy');
  assert.equal(copied[0], `Wall rack\n\n${RACK_DETAILS}`);
});

test('New idea: with no project, Copy copies every shared word, and Discard clears them', async (t) => {
  reset(); share();
  const copied = clipboard(t);
  const s = await open(t, { projects: [] });
  await loaded(s);
  await s.until(() => s.box.textContent.includes('no projects yet'), 'the no projects note');
  await s.click(s.button('Copy')!);
  await s.until(() => copied.length === 1, 'the copy');
  assert.equal(copied[0], RACK_DETAILS);
  assert.ok(readShare(), 'the slot stays after copying');
  await s.click(s.button('Discard')!);
  assert.equal(stored.has(SLOT), false);
  assert.match(s.box.textContent, /Discarded\. Nothing was saved\./);
});

test('New idea: when the switches cannot be read, the page works from the words on this device', async (t) => {
  reset(); share();
  const s = await open(t, { failSwitches: true });
  await loaded(s);
  assert.equal(props(s.name()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.ok(!s.box.textContent.includes(NOT_FOUND));
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].data.description, RACK_DETAILS);
  assert.equal(stored.has(SLOT), false);
});

test('New idea: Change picks another project, which is remembered and saved to', async (t) => {
  reset(); share();
  const s = await open(t, { projects: ['Garden', 'Harbour'], before: (ids) => rememberProject(ids[1]) });
  await loaded(s);
  await s.until(() => s.box.textContent.includes('It goes to Harbour.'), 'the chosen project');
  await s.click(s.button('Change')!);
  const select = s.find('SELECT');
  assert.ok(select, 'a list of projects');
  await act(async () => props(select).onChange({ target: { value: s.made[0].id } }));
  assert.match(s.box.textContent, /It goes to Garden\./);
  assert.equal(lastProject(), s.made[0].id);
  await s.submit();
  await s.until(() => s.ideas().length === 1);
  assert.equal(s.ideas()[0].project_id, s.made[0].id);
});

test('New idea: a lost share offers an empty page to write in with the switch on, and not with it off', async (t) => {
  reset();
  const on = await open(t, { address: '/idea?from=share-lost' });
  await on.until(() => on.box.textContent.includes(LOST_SHARE), 'the sentence');
  const write = on.button('Write an idea here');
  assert.ok(write, 'a way on');
  assert.equal(props(write).to ?? write.attributes.href, '/idea');
  await on.click(write);
  await on.until(() => on.form(), 'the empty page');
  assert.equal(on.at(), '/idea');
  assert.equal(props(on.name()!).value, '');
  const off = await open(t, { on: false, address: '/idea?from=share-lost' });
  await off.until(() => off.box.textContent.includes(LOST_SHARE), 'the sentence');
  assert.equal(off.button('Write an idea here'), undefined, 'the switch is off, so no empty page to write in');
});
