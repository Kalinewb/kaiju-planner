// "Read your plans without a connection", the part a person sees: the plans listed on the Offline screen and read in the side
// panel, the sentence for copies that expired, the line for a script that can't be loaded, and the Settings card.
// The real app is drawn into a fake page; the planner is out of reach, or is a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { connection } from '../web/src/connection.ts';
import { NO_ROOM, saveCopy, tooLong } from '../web/src/plan-copies.ts';
import type { PlanCopy } from '../web/src/plan-copies.ts';
import type { PlanDocument } from '../web/src/plan-document.ts';
import { COPIES, KEEPING } from '../web/src/plan-keys.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

/** Whether the reader's script can be fetched. Each opening of it gets a new address, so a second copy of the app asks again. */
const script = { fails: false, asked: 0 };
registerHooks({
  resolve(specifier, context, nextResolve) {
    const r = nextResolve(specifier, context);
    return specifier.endsWith('/saved-plans.tsx') ? { ...r, url: `${r.url}?${++script.asked}` } : r;
  },
  load(url, context, nextLoad) {
    if (url.includes('/saved-plans.tsx?') && script.fails) throw new Error('the script could not be fetched');
    // Node cannot read .tsx itself, so compile it as it is imported.
    if (!/\.tsx(\?|$)/.test(url)) return nextLoad(url, context);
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
doc.querySelectorAll = () => [];
doc.hidden = false;
doc.body = doc.createElement('body');
doc.documentElement = doc.createElement('html');
doc.documentElement.dataset = {};
/** What the page listens to, so that a test can press Escape, and Back can arrive as in a browser. */
const listening = new Map<string, Set<(e: unknown) => void>>();
const fire = (type: string, e: unknown) => { for (const fn of [...(listening.get(type) ?? [])]) fn(e); };
/** The browser's address and history. Going back arrives a moment later, with "popstate"; with no earlier page it leaves the app. */
const location = { pathname: '/', search: '', hash: '', origin: 'http://planner', reload() {}, get href() { return this.origin + this.pathname + this.search + this.hash; } };
const tab = { entries: [] as { state: unknown; url: string }[], at: 0, left: false };
const address = () => { const u = new URL(tab.entries[tab.at].url, location.origin); Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash }); };
const history = {
  get state() { return tab.entries[tab.at].state; },
  pushState(state: unknown, _: string, url: string) { tab.entries.splice(tab.at + 1, Infinity, { state, url }); tab.at++; address(); },
  replaceState(state: unknown, _: string, url?: string) { tab.entries[tab.at] = { state, url: url ?? tab.entries[tab.at].url }; address(); },
  go(delta: number) {
    setTimeout(() => {
      if (tab.at + delta < 0) { tab.left = true; return; }
      if (!tab.entries[tab.at + delta]) return;
      tab.at += delta; address(); fire('popstate', { state: tab.entries[tab.at].state });
    }, 0);
  },
};
const win: any = {
  document: doc, location, history, HTMLIFrameElement: class {}, scrollTo() {}, dispatchEvent() {},
  addEventListener(type: string, fn: (e: unknown) => void) { if (!listening.has(type)) listening.set(type, new Set()); listening.get(type)!.add(fn); },
  removeEventListener(type: string, fn: (e: unknown) => void) { listening.get(type)?.delete(fn); },
};
const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
let full = false;
for (const [name, value] of Object.entries({
  document: doc, location, localStorage: storage, window: win, IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const appFile: string = '../web/src/App.tsx';
const { App } = await import(appFile);

const PASSWORD = 'correct horse battery';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const plan = (title: string): PlanDocument => ({
  title, dateLine: 'December 11, 2026', approved: true,
  definition: [{ label: 'Vision', text: `${title} is a place to grow food`, byClaude: false }],
  groups: [{ title: 'Ideas', count: 1, rows: [{ name: 'Seed list', statusLine: 'Idea', description: 'Peas first', byClaude: true }] }],
  phases: [{ name: 'First beds', status: 'Not started', dates: 'Mar 1, 2027', byClaude: false }],
});
const copy = (title: string, ago: number): PlanCopy => ({ project_id: `id-${title}`, title, saved_at: new Date(Date.now() - ago).toISOString(), plan: plan(title) });
/** The day and time as this device writes them, which is what a person sees. */
const when = (iso: string) => ({ day: new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), time: new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) });

interface Device { copies?: PlanCopy[]; reachable?: boolean; on?: boolean; keeping?: boolean; secure?: boolean; path?: string; project?: Record<string, string>; app?: typeof App }

/** Opens the app: with the planner out of reach (the Offline screen), or logged in to a real server (Settings). */
async function openApp(t: TestContext, { copies = [], reachable = false, on = true, keeping = false, secure = true, path = '/', project, app = App }: Device = {}) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword(PASSWORD);
  const store = new Store(db);
  const pid = project && store.create({ kind: 'project', data: project }).id;
  const server = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  if (on) saveExperimentalSettings(db, { plan_copies: true });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await server.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];

  kept.clear(); full = false; script.fails = false;
  if (keeping) kept.set(KEEPING, '1');
  if (copies.length) kept.set(COPIES, JSON.stringify(copies));
  win.isSecureContext = secure;

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    if (!reachable) throw new TypeError('Failed to fetch');
    return server.request(String(input), { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const settle = screenSettler(box);
  const root = createRoot(box);
  // One place in the history, as when the installed app has just been opened.
  tab.entries = [{ state: null, url: path }]; tab.at = 0; tab.left = false; address();
  const router = createBrowserRouter([{ path: '*', element: createElement(app) }], { window: win });
  t.after(async () => { await act(async () => root.unmount()); router.dispose(); globalThis.fetch = realFetch; connection.report(true); });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (name: string) => box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent.includes(name));
  const ui = {
    box, settle, button,
    show: async () => { await act(async () => root.render(createElement(RouterProvider, { router }))); await settle(); },
    press: async (name: string) => { assert.ok(button(name), `a "${name}" button`); await act(async () => { props(button(name)).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    has: (name: string) => !!button(name),
    said: () => box.textContent,
    escape: async () => { await act(async () => fire('keydown', { key: 'Escape', stopPropagation() {}, preventDefault() {} })); await settle(); },
    /** Two presses before the first one has been answered. */
    pressTwice: async (name: string) => { await act(async () => { for (let i = 0; i < 2; i++) props(button(name)).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    go: async (delta: number) => { await act(async () => history.go(delta)); await settle(); },
    visit: async (to: string) => { await act(async () => { await router.navigate(to); }); await settle(); },
    pid,
  };
  return ui;
}

const SENTENCE = "Your projects can't be shown until this device can connect to it.";
const OUT_OF_DATE = 'It may be out of date, and nothing can be changed here.';

test('offline screen: each plan on this device is a row with the time it was saved, above Write down an idea', async (t) => {
  const garden = copy('Garden', 3 * HOUR), shed = copy('Shed', 5 * DAY);
  const app = await openApp(t, { copies: [shed, garden] });
  kept.set('kaiju-offline-notes-on', '1'); // this device also writes ideas, so that box is on the screen
  await app.show();
  const text = app.said();
  assert.ok(text.includes('Your plans on this device'));
  for (const c of [garden, shed]) {
    const { day, time } = when(c.saved_at);
    assert.ok(app.button(`${c.title}`)?.textContent.includes(`Saved ${day}, ${time}`), `${c.title}'s row says when it was saved`);
  }
  assert.ok(text.includes('Write down an idea'), 'the idea box is on the screen');
  assert.ok(text.indexOf('Your plans on this device') < text.indexOf('Write down an idea'));
  assert.equal(text.includes(SENTENCE), false, 'the sentence that no project can be shown is gone');
  assert.ok(text.includes("Can't reach your planner"));
  assert.ok(app.has('Try again'));
  assert.ok(text.indexOf('Garden') < text.indexOf('Shed'), 'the newest plan comes first');
});

test('offline screen: every row is a button of at least 44 px', async (t) => {
  const app = await openApp(t, { copies: [copy('Garden', HOUR)] });
  await app.show();
  const row: any = app.button('Garden');
  assert.ok(row, 'a row for the plan');
  assert.match(String(row.className ?? row.attributes.class ?? row.attributes.className), /\bmin-h-11\b/);
});

test('offline screen: with no copies it is as it was, with its sentence and no plans', async (t) => {
  const app = await openApp(t, { copies: [] });
  await app.show();
  assert.ok(app.said().includes(SENTENCE));
  assert.equal(app.said().includes('Your plans on this device'), false);
});

test('reader: a row opens the plan under its note, with Claude\'s mark, and Close returns to the list', async (t) => {
  const garden = copy('Garden', 3 * HOUR);
  const app = await openApp(t, { copies: [garden] });
  await app.show();
  assert.equal(app.said().includes(OUT_OF_DATE), false);
  await app.press('Garden');
  const { day, time } = when(garden.saved_at);
  assert.ok(app.said().includes(`Saved on this device on ${day} at ${time}. ${OUT_OF_DATE}`));
  assert.ok(app.said().includes('Garden is a place to grow food'), 'the definition is shown');
  assert.ok(app.said().includes('Seed list (suggested by Claude, not approved yet)'), 'Claude\'s unapproved text keeps its mark');
  assert.ok(app.said().includes('First beds'));
  assert.equal(app.said().includes('(suggested by Claude, not approved yet)First'), false);
  await app.press('Close');
  assert.equal(app.said().includes(OUT_OF_DATE), false);
  assert.ok(app.said().includes('Your plans on this device'));
  assert.ok(app.has('Garden'));
});

test('reader: Escape returns to the list', async (t) => {
  const app = await openApp(t, { copies: [copy('Garden', HOUR)] });
  await app.show();
  await app.press('Garden');
  assert.ok(app.said().includes(OUT_OF_DATE));
  await app.escape();
  assert.equal(app.said().includes(OUT_OF_DATE), false);
  assert.ok(app.has('Garden'));
});

test('reader: the phone\'s Back button returns to the list, with no earlier page in the app', async (t) => {
  const app = await openApp(t, { copies: [copy('Garden', HOUR)], path: '/projects?from=home' });
  await app.show();
  assert.equal(tab.entries.length, 1, 'the app has just been opened');
  await app.press('Garden');
  assert.ok(app.said().includes(OUT_OF_DATE));
  await app.go(-1);
  assert.equal(tab.left, false, 'Back did not leave the app');
  assert.equal(app.said().includes(OUT_OF_DATE), false, 'the reader is closed');
  assert.equal(location.href, 'http://planner/projects?from=home', 'the address did not change');
  assert.ok(app.has('Garden') && app.has('Try again'));
  // With the reader closed, Back is the browser's own again.
  await app.go(-1);
  assert.equal(tab.left, true);
});

test('reader: closing leaves no extra Back step, also when Close is pressed twice', async (t) => {
  const app = await openApp(t, { copies: [copy('Garden', HOUR)] });
  await app.show();
  for (const close of [() => app.press('Close'), () => app.escape(), () => app.pressTwice('Close')]) {
    await app.press('Garden');
    assert.equal(tab.at, 1);
    await close();
    assert.equal(app.said().includes(OUT_OF_DATE), false);
    assert.deepEqual([tab.at, tab.left], [0, false], 'back at the first step, still in the app');
  }
  // Forward opens the plan again, and it closes as before.
  await app.go(1);
  assert.ok(app.said().includes(OUT_OF_DATE));
  await app.press('Close');
  assert.equal(app.said().includes(OUT_OF_DATE), false);
  assert.deepEqual([tab.at, tab.left], [0, false]);
});

test('offline screen: when every copy was too old, it says they were removed', async (t) => {
  const app = await openApp(t, { copies: [copy('Garden', 15 * DAY), copy('Shed', 20 * DAY)] });
  await app.show();
  assert.ok(app.said().includes('The saved copies were more than 14 days old, so they were removed.'));
  assert.equal(app.said().includes(SENTENCE), false);
  assert.equal(kept.has(COPIES), false, 'the old copies are gone from the device');
  assert.equal(app.has('Garden'), false);
});

test('offline screen: a script that cannot be loaded says so, and the rest of the screen works', async (t) => {
  const failing: any = await import(`${appFile}?failing`);
  const app = await openApp(t, { copies: [copy('Garden', HOUR)], app: failing.App });
  script.fails = true;
  await app.show();
  assert.ok(app.said().includes("Your saved plans can't be opened right now. Reload the page when you're connected."));
  assert.ok(app.said().includes("Can't reach your planner"), 'not the crash screen');
  assert.ok(app.has('Try again'));
  assert.equal(app.said().includes(SENTENCE), false);
});

const keepButton = 'Keep my plans on this device';
const NOT_SECURE = 'Kaiju can open without a connection only from an https address.';
const IPHONE = 'On an iPhone or iPad, press this inside the installed app, because Safari and the app keep their own copies.';

test('settings: the switch is on the page, and the card shows only while it is on', async (t) => {
  const off = await openApp(t, { reachable: true, on: false, path: '/settings' });
  await off.show();
  assert.ok(off.said().includes('Read your plans without a connection.'), 'the switch is there');
  assert.equal(off.has(keepButton), false);
  assert.equal(off.said().includes(IPHONE), false);

  const on = await openApp(t, { reachable: true, path: '/settings' });
  await on.show();
  assert.ok(on.has(keepButton));
  assert.ok(on.said().includes('Anyone using this device can read it.'));
  assert.ok(on.said().includes(IPHONE));
  assert.equal(on.has('Stop keeping them'), false, 'nothing to stop yet');
});

test('settings: Keep my plans on this device chooses this device, and Stop keeping them removes the copies and the choice', async (t) => {
  const app = await openApp(t, { reachable: true, path: '/settings', copies: [copy('Garden', HOUR), copy('Shed', HOUR)] });
  await app.show();
  assert.ok(app.has('Stop keeping them'), 'a device with copies can always stop');
  await app.press(keepButton);
  assert.equal(kept.get(KEEPING), '1');
  assert.ok(app.said().includes('This device keeps 2 plans.'));
  assert.equal(app.has(keepButton), false);
  await app.press('Stop keeping them');
  assert.equal(kept.has(COPIES) || kept.has(KEEPING), false);
  assert.ok(app.has(keepButton));
});

test('settings: the count says 1 plan for one and 0 plans with nothing yet', async (t) => {
  const one = await openApp(t, { reachable: true, path: '/settings', keeping: true, copies: [copy('Garden', HOUR)] });
  await one.show();
  assert.ok(one.said().includes('This device keeps 1 plan.'));
  assert.equal(one.said().includes('1 plans'), false);

  const none = await openApp(t, { reachable: true, path: '/settings', keeping: true });
  await none.show();
  assert.ok(none.said().includes('This device keeps 0 plans.'));
});

test('settings: on a plain http address there is no Keep button, and it says why', async (t) => {
  const app = await openApp(t, { reachable: true, path: '/settings', secure: false });
  await app.show();
  assert.equal(app.has(keepButton), false);
  assert.ok(app.said().includes(NOT_SECURE));
  assert.equal(app.has('Stop keeping them'), false);

  const had = await openApp(t, { reachable: true, path: '/settings', secure: false, keeping: true, copies: [copy('Garden', HOUR)] });
  await had.show();
  assert.equal(had.has(keepButton), false);
  assert.ok(had.has('Stop keeping them'), 'a device that keeps plans can still stop');
  assert.ok(had.said().includes('This device keeps 1 plan.'));
});

test('settings: a plan that was refused for lack of room shows the reason and what to do next', async (t) => {
  const app = await openApp(t, { reachable: true, keeping: true, project: { name: 'Garden' } });
  await app.show();
  full = true;
  await app.visit(`/p/${app.pid}/dashboard`); // the saver tries to keep the open project
  assert.equal(kept.has(COPIES), false);
  await app.visit('/settings');
  assert.ok(app.said().includes('This device keeps 0 plans.'));
  assert.ok(app.said().includes(`${NO_ROOM}. Free some space on this device, then open the project again.`));

  // The next step works: with room again, opening the project keeps it and the message goes.
  full = false;
  await app.visit(`/p/${app.pid}/dashboard`);
  await app.visit('/settings');
  assert.ok(app.said().includes('This device keeps 1 plan.'));
  assert.equal(app.said().includes(NO_ROOM), false);
});

test('settings: a plan that is too long to keep shows the reason and what to do next', async (t) => {
  const app = await openApp(t, { reachable: true, keeping: true, copies: [copy('Shed', HOUR)], path: '/settings' });
  const long = copy('Garden', 0);
  long.plan.definition[0].text = 'x'.repeat(300_000);
  assert.equal(saveCopy(long).ok, false);
  await app.show();
  assert.ok(app.said().includes(`${tooLong('Garden')}. Make its longest texts shorter, then open the project again. Your other plans are still kept.`));
});

test('settings: when this device refuses the choice itself, it says to press Keep again', async (t) => {
  const app = await openApp(t, { reachable: true, path: '/settings' });
  await app.show();
  full = true; // no room even for the choice
  await app.press(keepButton);
  assert.ok(app.said().includes(`${NO_ROOM}. Free some space on this device, then press “${keepButton}” again.`));
  assert.equal(kept.has(KEEPING), false);
  assert.equal(app.has('Stop keeping them'), false);
  full = false;
  await app.press(keepButton);
  assert.equal(kept.get(KEEPING), '1');
  assert.equal(app.said().includes(NO_ROOM), false);
});
