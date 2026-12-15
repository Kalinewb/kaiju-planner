// The idea box on the Overview: Enter saves an idea at once with no other choices, without a connection it is kept on
// the device (held-notes) to be added later, and nothing shows while the setting is off. Over a real planner, drawn into a stand-in page.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { experimentalSettings, saveExperimentalSettings } from '../server/experimental.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

let focused: FakeNode | null = null;
Object.assign(FakeNode.prototype, { focus(this: FakeNode) { focused = this; }, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
const keys: ((e: any) => void)[] = [];
const stored = new Map<string, string>();
const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, String(v)), removeItem: (k: string) => void stored.delete(k) };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener: (type: string, f: (e: any) => void) => { if (type === 'keydown') keys.push(f); }, removeEventListener: (type: string, f: (e: any) => void) => { const i = keys.indexOf(f); if (type === 'keydown' && i >= 0) keys.splice(i, 1); } }, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });

const { Overview } = await import('../web/src/overview.tsx');
const { isIdeaShortcut } = await import('../web/src/idea-box.tsx');
const { pickProject, lastProject, rememberProject } = await import('../web/src/idea-box.ts');
const { readNotes, removeNote } = await import('../web/src/held-notes.ts');
const { connection } = await import('../web/src/connection.ts');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });

/** The Overview over a real planner. `projects` are made in order; `down` makes every request fail as if the planner could not be reached. */
async function overview(t: TestContext, { on = true, projects = ['Garden'], before }: { on?: boolean; projects?: string[]; before?: (ids: string[]) => void } = {}) {
  stored.clear(); connection.report(true); focused = null;
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  saveExperimentalSettings(store.db, { idea_box: on });
  const made = projects.map((name) => store.create({ kind: 'project', data: { name } }));
  before?.(made.map((m) => m.id));
  const asked: string[] = []; const state = { down: false, refuse: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${url}`);
    if (state.down && init.method === 'POST') throw new TypeError('fetch failed');
    if (state.refuse && init.method === 'POST') return new Response(JSON.stringify({ error: 'The name is too long.' }), { status: 400 });
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; connection.report(true); });
  const context = { expState: { four_places: false, idea_box: on } };
  const routes = [{ element: createElement(Outlet, { context }), children: [{ path: '/', element: createElement(Overview) }] }];
  await act(async () => root.render(createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: ['/'] }) })));
  const until = async (done: () => unknown) => {
    for (let i = 0; i < 300; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  await until(() => box.textContent.includes('Overview') && box.all().some((n) => n.nodeName === 'H2' || n.nodeName === 'A'));
  const field = () => box.all().find((n) => n.nodeName === 'INPUT' && n.attributes['aria-describedby']);
  const form = () => box.all().find((n) => n.nodeName === 'FORM' && n.attributes['aria-label'] === 'Idea box');
  const type = async (text: string) => { await act(async () => { const f = field()!; f.value = text; props(f).onChange({ target: f }); }); };
  const enter = async () => { await act(async () => { props(form()!).onSubmit({ preventDefault() {} }); }); await wait(); };
  const select = () => box.all().find((n) => n.nodeName === 'SELECT');
  return { box, store, made, asked, state, until, field, form, type, enter, select };
}

test('idea box: the setting is off by default and is saved by itself', () => {
  const db = openDb(':memory:');
  assert.equal(experimentalSettings(db).idea_box, false);
  assert.equal(saveExperimentalSettings(db, { idea_box: true }).idea_box, true);
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_idea_box'").get() as { value: string }).value, '1');
  assert.equal(saveExperimentalSettings(db, { idea_box: false }).idea_box, false);
  assert.throws(() => saveExperimentalSettings(db, { idea_box: 'yes' as never }), /idea_box/);
});

for (const [scope, allowed] of [['drafts', false], ['manager', false], ['admin', true], ['full', true]] as const) {
  test(`idea box: a ${scope} token ${allowed ? 'can' : 'cannot'} change the setting`, async () => {
    const db = openDb(':memory:');
    const auth = new Auth(db); auth.setPassword('correct horse battery');
    const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
    const hdr = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
    const login = await app.request('/api/auth/login', { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'correct horse battery' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const made = await (await app.request('/api/tokens', { method: 'POST', headers: { ...hdr, cookie }, body: JSON.stringify({ name: scope, scope }) })).json() as { token: string };
    const r = await app.request('/api/experimental', { method: 'POST', headers: { ...hdr, authorization: `Bearer ${made.token}` }, body: JSON.stringify({ idea_box: true }) });
    assert.equal(r.status, allowed ? 200 : 403);
    assert.equal(experimentalSettings(db).idea_box, allowed);
  });
}

test('idea box: nothing is shown while the setting is off', async (t) => {
  const s = await overview(t, { on: false });
  assert.ok(!s.box.textContent.includes('Got an idea?'));
  assert.ok(!s.form());
  assert.ok(!s.asked.some((a) => a.includes('idea-box')));
});

test('idea box: pressing Enter saves the idea at once as a feature with the status Idea, and asks nothing else', async (t) => {
  const s = await overview(t);
  await s.until(() => s.form());
  assert.equal(s.select(), undefined, 'one project: no project to choose');
  assert.equal(s.box.all().filter((n) => n.attributes.role === 'radio').length, 0, 'no kind to choose');
  await s.type('Let me sort the shopping list');
  await s.enter();
  const saved = s.store.list({ project_id: s.made[0].id, kind: 'feature' });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'Let me sort the shopping list');
  assert.equal(saved[0].status, 'Idea');
  await s.until(() => s.box.textContent.includes('Saved in Garden'));
  assert.match(s.box.textContent, /“Let me sort the shopping list”\. Status: Idea\./);
  assert.equal(s.field()!.value, '', 'the box is empty for the next idea');
  assert.equal(readNotes().notes.length, 0);
});

test('idea box: an empty box saves nothing', async (t) => {
  const s = await overview(t);
  await s.until(() => s.form());
  await s.type('   ');
  await s.enter();
  assert.ok(!s.asked.some((a) => a.startsWith('POST /api/entities')));
});

test('idea box: without a connection the idea is kept on this device, and said to be waiting', async (t) => {
  const s = await overview(t);
  await s.until(() => s.form());
  s.state.down = true;
  await s.type('Work on the train');
  await s.enter();
  await s.until(() => s.box.textContent.includes('kept on this device'));
  assert.match(s.box.textContent, /waiting to be added to Garden/);
  assert.equal(s.field()!.value, '');
  const { notes } = readNotes();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, 'Work on the train');
  assert.equal(notes[0].kind, 'feature');
  assert.equal(notes[0].project_id, s.made[0].id);
  assert.equal(s.store.list({ project_id: s.made[0].id, kind: 'feature' }).length, 0);
  // The waiting idea is still said to be there while the connection is lost.
  assert.match(s.box.textContent, /1 idea is waiting on this device/);
  removeNote(notes[0].id);
});

test('idea box: an idea the planner refuses stays in the box with what to do next', async (t) => {
  const s = await overview(t);
  await s.until(() => s.form());
  s.state.refuse = true;
  await s.type('A very long idea');
  await s.enter();
  const alert = s.box.all().find((n) => n.attributes.role === 'alert');
  assert.ok(alert, `no message: ${s.box.textContent}`);
  assert.match(alert.textContent, /Not saved\./);
  assert.match(alert.textContent, /still in the box/);
  assert.match(alert.textContent, /The name is too long\./);
  assert.equal(s.field()!.value, 'A very long idea');
  assert.equal(readNotes().notes.length, 0, 'a refusal is not kept as if the planner was away');
});

test('idea box: with several projects it asks once, remembers the choice, and uses it next time', async (t) => {
  const s = await overview(t, { projects: ['Garden', 'Harbour'] });
  await s.until(() => s.form());
  assert.match(s.box.textContent, /Choose a project for your ideas/);
  await s.type('A lighthouse');
  await s.enter();
  assert.equal(s.store.list({ kind: 'feature' }).length, 0, 'nothing is saved before the project is chosen');
  assert.match(s.box.textContent, /Choose which project this idea is for/);
  const select = s.select()!;
  await act(async () => { props(select).onChange({ target: { value: s.made[1].id } }); });
  assert.equal(lastProject(), s.made[1].id);
  assert.equal(s.field()!.value, 'A lighthouse', 'the words are still there');
  await s.enter();
  await s.until(() => s.box.textContent.includes('Saved in Harbour'));
  assert.equal(s.store.list({ project_id: s.made[1].id, kind: 'feature' }).length, 1);
  // The next idea goes to the same place with no question.
  await s.type('A second jetty');
  await s.enter();
  assert.equal(s.store.list({ project_id: s.made[1].id, kind: 'feature' }).length, 2);
});

test('idea box: the project used last on this device is used again with no question', async (t) => {
  const s = await overview(t, { projects: ['Garden', 'Harbour'], before: (ids) => rememberProject(ids[1]) });
  await s.until(() => s.form());
  assert.match(s.box.textContent, /It goes to Harbour\./);
  assert.equal(s.select(), undefined, 'no question');
  await s.type('A second jetty');
  await s.enter();
  assert.equal(s.store.list({ project_id: s.made[1].id, kind: 'feature' }).length, 1);
  assert.equal(s.store.list({ project_id: s.made[0].id, kind: 'feature' }).length, 0);
  // Change shows the choice again.
  const change = s.box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Change');
  assert.ok(change);
  await act(async () => { props(change).onClick(); });
  assert.ok(s.select());
});

test('idea box: which project gets the idea', () => {
  const two = [{ id: 'a' }, { id: 'b' }];
  assert.equal(pickProject(two, 'a', 'b', 'b'), 'a', 'the one just chosen comes first');
  assert.equal(pickProject(two, undefined, 'b', 'a'), 'b', 'then the one open on the Overview');
  assert.equal(pickProject(two, undefined, undefined, 'a'), 'a', 'then the one used last');
  assert.equal(pickProject(two, undefined, 'gone', 'gone'), undefined, 'a project that is gone does not count, so the person is asked');
  assert.equal(pickProject([{ id: 'only' }], undefined, undefined, undefined), 'only', 'the only project needs no choice');
  assert.equal(pickProject(two), undefined);
});

test('idea box: the last project is remembered on this device, and a blocked device is no failure', () => {
  const kept = new Map<string, string>();
  rememberProject('p1', { setItem: (k, v) => void kept.set(k, v) });
  assert.equal(lastProject({ getItem: (k) => kept.get(k) ?? null }), 'p1');
  assert.doesNotThrow(() => rememberProject('p2', { setItem: () => { throw new Error('blocked'); } }));
  assert.equal(lastProject({ getItem: () => { throw new Error('blocked'); } }), undefined);
});

test('idea box: the shortcut is the plain I key, not while typing and not under a window', () => {
  const press = (over: object = {}) => ({ key: 'i', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, ...over });
  const el = (nodeName: string, extra: object = {}) => ({ nodeName, ...extra }) as unknown as Element;
  assert.ok(isIdeaShortcut(press(), null, false));
  assert.ok(isIdeaShortcut(press({ key: 'I' }), el('BODY'), false));
  assert.ok(!isIdeaShortcut(press(), el('INPUT'), false), 'typing in a box');
  assert.ok(!isIdeaShortcut(press(), el('TEXTAREA'), false));
  assert.ok(!isIdeaShortcut(press(), el('DIV', { isContentEditable: true }), false));
  assert.ok(!isIdeaShortcut(press(), null, true), 'a window is open');
  for (const m of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented', 'isComposing']) assert.ok(!isIdeaShortcut(press({ [m]: true }), null, false), m);
  assert.ok(!isIdeaShortcut(press({ key: 'k' }), null, false));
});

test('idea box: the I key moves the keyboard into the box', async (t) => {
  const s = await overview(t);
  await s.until(() => s.form() && keys.length);
  let stopped = false;
  await act(async () => { for (const f of [...keys]) f({ key: 'i', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, preventDefault() { stopped = true; } }); });
  assert.ok(stopped);
  assert.equal(focused, s.field());
});

test('idea box: the Settings row says what it does in plain words, and is a finger-sized switch', () => {
  const source = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  const row = /export function IdeaBoxSwitch[\s\S]*?\n}\n/.exec(source)?.[0] ?? '';
  assert.match(row, /min-h-11/);
  assert.match(row, /role="switch"/);
  assert.match(row, /<strong>Idea box\.<\/strong>/);
  assert.match(row, /SwitchMessage id="idea_box"/);
  assert.match(source, /<IdeaBoxSwitch on=\{st\.data\.idea_box\} busy=\{busy\} onChange=\{\(idea_box\) => saveSwitch\(\{ idea_box \}, 'Idea box'\)\} \/>/);
});

test('idea box: the box is loaded apart from the first screen, and touch targets are finger-sized', () => {
  const overviewSource = readFileSync(new URL('../web/src/overview.tsx', import.meta.url), 'utf8');
  assert.match(overviewSource, /lazyPage\(\(\) => import\('\.\/idea-box\.tsx'\), 'IdeaBox'/);
  assert.ok(!/from '\.\/idea-box\.tsx'/.test(overviewSource), 'a static import would put the box in the entry script');
  const box = readFileSync(new URL('../web/src/idea-box.tsx', import.meta.url), 'utf8');
  assert.equal((box.match(/<input /g) ?? []).length, 1);
  for (const line of box.split('\n').filter((l) => /<(input|select|Button|button|Link) /.test(l))) assert.match(line, /min-h-11/, line.trim());
});
