// "Read your plans without a connection": when the app starts, changes project, meets the switch or logs out, what
// happens to the plans kept on this device. The real app is drawn into a fake page and talks to a real server.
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
import { connection } from '../web/src/connection.ts';
import { LOG_OUT_FAILED } from '../web/src/log-out.ts';
import { planDocument } from '../web/src/plan-document.ts';
import { COPIES, KEEPING } from '../web/src/plan-keys.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

/** How the saver's script arrives: at once, when the gate opens, or not at all. */
const script: { gate: Promise<void> | null; fails: boolean; asked: number } = { gate: null, fails: false, asked: 0 };
(globalThis as any).saverScript = script;
registerHooks({
  // A new address each time, so that every opening of the app fetches the script again.
  resolve(specifier, context, nextResolve) {
    const r = nextResolve(specifier, context);
    return specifier.endsWith('/plan-saver.ts') ? { ...r, url: `${r.url}?${++script.asked}` } : r;
  },
  load(url, context, nextLoad) {
    if (url.includes('/plan-saver.ts?')) {
      if (script.fails) throw new Error('the script could not be fetched');
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
      return { format: 'module', source: `${source}\nawait globalThis.saverScript.gate;`, shortCircuit: true };
    }
    // Node cannot read .tsx itself, so compile it as it is imported.
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what the whole app also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.querySelector = () => null;
doc.hidden = false;
doc.body = doc.createElement('body');
doc.documentElement = doc.createElement('html');
doc.documentElement.dataset = {};
const location = { href: '/p', reload() {} };
const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
for (const [name, value] of Object.entries({
  document: doc, location, localStorage: storage, IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  window: { document: doc, location, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {} },
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const appFile: string = '../web/src/App.tsx';
const { App } = await import(appFile);

const PASSWORD = 'correct horse battery';

interface Device { loggedIn?: boolean; reachable?: boolean; on?: boolean; keeping?: boolean; copies?: boolean; path?: 'garden' | '/' }

/** Opens the app on a device that has a copy of the Garden project, as an earlier day left it. */
async function openApp(t: TestContext, { loggedIn = true, reachable = true, on = true, keeping = true, copies = true, path = '/' }: Device = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword(PASSWORD);
  const server = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  if (on) saveExperimentalSettings(db, { plan_copies: true });
  const garden = store.create({ kind: 'project', data: { name: 'Garden' } });
  const shed = store.create({ kind: 'project', data: { name: 'Shed' } });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await server.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = loggedIn ? login.headers.get('set-cookie')!.split(';')[0] : '';

  kept.clear();
  if (keeping) kept.set(KEEPING, '1');
  const anHourAgo = new Date(Date.now() - 60 * 60_000);
  const list = JSON.stringify([{ project_id: garden.id, title: 'Garden', saved_at: anHourAgo.toISOString(), plan: planDocument({ project: garden, features: [], tasks: [], issues: [], phases: [], now: anHourAgo }) }]);
  if (copies) kept.set(COPIES, list);

  const asked: string[] = [];
  const ctl = { fail: '', hold: '' }; let held = 0;
  let release = () => {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    asked.push(url);
    if (!reachable || (ctl.fail && url.includes(ctl.fail))) throw new TypeError('Failed to fetch');
    const answer = await server.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
    if (ctl.hold && url.includes(ctl.hold)) { held++; await new Promise<void>((go) => { release = go; }); held--; }
    return answer;
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const settle = screenSettler(box, { held: () => held });
  const root = createRoot(box);
  const router = createMemoryRouter([{ path: '*', element: createElement(App) }], { initialEntries: [path === '/' ? '/' : `/p/${garden.id}/definition`] });
  t.after(async () => {
    release();
    await act(async () => root.unmount());
    globalThis.fetch = realFetch; connection.report(true); Object.assign(script, { gate: null, fails: false });
  });
  const show = async () => { await act(async () => root.render(createElement(RouterProvider, { router }))); await settle(); };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (name: string) => box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
  return {
    garden, shed, list, ctl, show, settle, box,
    press: async (name: string) => { assert.ok(button(name), `a "${name}" button`); await act(async () => { props(button(name)).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    has: (name: string) => !!button(name),
    go: async (to: string) => { await act(async () => { await router.navigate(to); }); await settle(); },
    release: async () => { release(); await settle(); },
    /** The four lists the saver reads for a project: the phases are asked for by nothing else on these pages. */
    savesBegun: () => asked.filter((u) => u.includes('kind=phase')),
    titles: () => (JSON.parse(kept.get(COPIES) ?? '[]') as { title: string }[]).map((c) => c.title),
  };
}

test('start: a planner that says you are logged out clears the copies, and the device stays chosen', async (t) => {
  const app = await openApp(t, { loggedIn: false });
  await app.show();
  assert.ok(app.has('Log in'));
  assert.deepEqual([...kept], [[KEEPING, '1']]);
});

test('start: logged in, or with the planner out of reach, the copies stay', async (t) => {
  const inside = await openApp(t);
  await inside.show();
  assert.ok(inside.has('Log out'));
  assert.equal(kept.get(COPIES), inside.list);

  const away = await openApp(t, { reachable: false });
  await away.show();
  assert.ok(away.has('Try again'));
  assert.equal(kept.get(COPIES), away.list);
  assert.equal(kept.get(KEEPING), '1');
});

test('open: the open project is saved, and so is the next one', async (t) => {
  const app = await openApp(t, { path: 'garden', copies: false });
  await app.show();
  assert.deepEqual(app.titles(), ['Garden']);
  await app.go(`/p/${app.shed.id}/definition`);
  assert.deepEqual(app.titles(), ['Garden', 'Shed']);
});

test('open: a device that was not chosen saves nothing and does not fetch the saver', async (t) => {
  const before = script.asked;
  const app = await openApp(t, { path: 'garden', keeping: false, copies: false });
  await app.show();
  assert.deepEqual(app.savesBegun(), []);
  assert.equal(script.asked, before);
  assert.equal(kept.size, 0);
});

test('switch: off clears the copies and the choice of the device, and saves nothing', async (t) => {
  const app = await openApp(t, { path: 'garden', on: false });
  await app.show();
  assert.deepEqual(app.savesBegun(), []);
  assert.equal(kept.has(COPIES) || kept.has(KEEPING), false);
});

test('switch: one that cannot be read changes nothing', async (t) => {
  const app = await openApp(t, { path: 'garden' });
  app.ctl.fail = '/api/experimental';
  await app.show();
  assert.deepEqual(app.savesBegun(), []);
  assert.equal(kept.get(COPIES), app.list);
  assert.equal(kept.get(KEEPING), '1');
});

test('saver script: one that arrives after its project was left saves only the project now open', async (t) => {
  let arrive = () => {};
  script.gate = new Promise<void>((go) => { arrive = go; });
  const app = await openApp(t, { path: 'garden', copies: false });
  await app.show();
  await app.go(`/p/${app.shed.id}/definition`);
  assert.equal(kept.has(COPIES), false, 'the script is still on its way');
  arrive();
  await app.settle();
  assert.deepEqual(app.titles(), ['Shed']);
  assert.ok(app.savesBegun().every((u) => u.includes(app.shed.id)));
});

test('saver script: one that cannot be fetched does nothing, and the page works', async (t) => {
  script.fails = true;
  const app = await openApp(t, { path: 'garden' });
  await app.show();
  assert.ok(app.has('Log out') && app.box.textContent.includes('Garden'));
  assert.equal(kept.get(COPIES), app.list);
});

test('log out: a confirmed one clears the copies and leaves the device chosen; a refused one keeps them', async (t) => {
  const app = await openApp(t);
  await app.show();
  app.ctl.fail = '/api/auth/logout';
  await app.press('Log out');
  assert.ok(app.box.textContent.includes(LOG_OUT_FAILED));
  assert.equal(kept.get(COPIES), app.list);
  app.ctl.fail = '';
  await app.press('Log out');
  assert.ok(app.has('Log in'));
  assert.deepEqual([...kept], [[KEEPING, '1']]);
});

test('log out: a save still under way writes nothing afterwards', async (t) => {
  const app = await openApp(t, { path: 'garden' });
  app.ctl.hold = 'kind=phase';
  await app.show();
  assert.equal(app.savesBegun().length, 1, 'the save had begun');
  await app.press('Log out');
  assert.ok(app.has('Log in'));
  await app.release();
  assert.equal(kept.has(COPIES), false);
});
