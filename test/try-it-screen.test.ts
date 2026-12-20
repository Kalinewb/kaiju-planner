// "Try it" (experimental) on screen: the cards on Needs you (?try=1), what each button sends, what happens when a request
// fails or the record changed elsewhere, Undo, typed words and the Back button, both starting points, and that nothing
// changes or is asked for while the setting is off. Requests go to a real in-memory planner.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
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
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
// Where the keyboard was sent, newest last.
const focused: FakeNode[] = [];
FakeNode.prototype.focus = function focus(this: FakeNode) { focused.push(this); };

const needsFile: string = '../web/src/needs.tsx';
const progressFile: string = '../web/src/progress-page.tsx';
const toastFile: string = '../web/src/toast.tsx';
const { NeedsYou } = await import(needsFile);
const { ProgressPage } = await import(progressFile);
const { ToastHost, dismiss } = await import(toastFile);
const { blocksPage } = await import('../web/src/unsaved.ts');

const ON = { four_places: false, try_it: true };
/** No switches in the page's context at all, as older screens and tests draw it. */
const NONE = Symbol('no switches');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A real planner with one project, logged in as the owner. */
async function planner() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.approve(store.create({ kind: 'project', data: { name: 'Garden' } }).id);
  const fix = (name: string, data: Record<string, string> = {}) => { const i = store.create({ kind: 'issue', project_id: project.id, data: { name, ...data } }); return store.setStatus(i.id, 'Fixed (needs retest)', false, 'Claude Code', `Fixed it. Open the page and try ${name}.`); };
  const feature = (name: string, data: Record<string, string> = {}) => { const f = store.create({ kind: 'feature', project_id: project.id, data: { name, ...data } }); store.approve(f.id); return store.setStatus(f.id, 'Testing'); };
  return { store, app, cookie, from, project, fix, feature };
}
type Planner = Awaited<ReturnType<typeof planner>>;

/** Draws a page at `url` with the switches in `exp`. Every request reaches the planner and is noted; `net.fail` makes some fail as if offline. */
async function view(t: TestContext, p: Planner, url: string, exp: unknown = ON, fail = (_m: string, _p: string) => false) {
  const net = { sent: [] as { method: string; path: string; body: any }[], fail };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    net.sent.push({ method, path: String(u), body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (net.fail(method, String(u))) throw new TypeError('fetch failed');
    return p.app.request(String(u), { ...init, headers: { ...(init.headers as Record<string, string>), ...p.from, cookie: p.cookie } });
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box: any = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 500; i++) dismiss(i); });
  await act(async () => root.render(createElement('div', null,
    createElement(MemoryRouter, { initialEntries: [url] }, createElement(Routes, null,
      createElement(Route, { path: '/p/:pid', element: createElement(Outlet, { context: { project: p.store.get(p.project.id), expState: exp === NONE ? undefined : exp } }) },
        createElement(Route, { path: 'needs', element: createElement(NeedsYou) }),
        createElement(Route, { path: 'progress', element: createElement(ProgressPage) })))),
    createElement(ToastHost))));
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const text = () => box.textContent as string;
  // A change makes every list read again about 60 ms later.
  const settle = (ms = 120) => act(async () => { await sleep(ms); });
  const until = async (what: () => unknown, why = 'not on screen') => {
    for (let i = 0; i < 150; i++) { if (what()) return; await settle(20); }
    assert.fail(`${why}: ${text()}`);
  };
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && (n.textContent as string).startsWith(name));
  const press = async (name: string, times = 1) => {
    const b = button(name);
    assert.ok(b, `no button "${name}" in: ${text()}`);
    await act(async () => { for (let i = 0; i < times; i++) props(b).onClick({ preventDefault() {}, button: 0 }); });
    await settle();
  };
  const heading = () => all().find((n) => n.nodeName === 'H2' && n.attributes.tabindex === '-1');
  const type = async (words: string) => {
    const area = all().find((n) => n.nodeName === 'TEXTAREA');
    assert.ok(area, 'no box to type in');
    await act(async () => { props(area).onChange({ target: { value: words } }); });
  };
  const posts = () => net.sent.filter((r) => r.method !== 'GET');
  const markup = (n: any = box): string => n.nodeType === 3 ? n.nodeValue
    : `<${n.nodeName}${Object.entries(n.attributes).sort().map(([k, v]) => ` ${k}="${v}"`).join('')}>${n.childNodes.length ? n.childNodes.map(markup).join('') : n.nodeValue}</${n.nodeName}>`;
  return { box, net, all, props, text, settle, until, button, press, heading, type, posts, markup };
}

test('try it: with the switch off, unknown or not read, Needs you is drawn as today, also with ?try=1, and nothing extra is asked for', async (t) => {
  const p = await planner();
  p.fix('Crash on start'); p.feature('Rename a project');
  const draw = async (url: string, exp: unknown) => { const v = await view(t, p, url, exp); await v.until(() => v.text().includes('Fixes to retest')); await v.settle(); return { markup: v.markup(), asked: v.net.sent.map((r) => r.path.replace(/project=[^&]*/, '')).sort() }; };
  // "Today" is the page drawn with switches that do not know Try it at all.
  const today = await draw(`/p/${p.project.id}/needs`, { four_places: false });
  for (const [exp, same] of [[{ four_places: false, try_it: false }, { four_places: false }], ['failed', 'failed'], [NONE, NONE]] as const) {
    const plain = exp === same ? await draw(`/p/${p.project.id}/needs`, same) : today;
    for (const url of [`/p/${p.project.id}/needs`, `/p/${p.project.id}/needs?try=1`]) {
      const now = await draw(url, exp);
      assert.equal(now.markup, plain.markup, `${JSON.stringify(exp)} ${url}`);
      assert.deepEqual(now.asked, plain.asked, `${JSON.stringify(exp)} ${url}`);
      assert.doesNotMatch(now.markup, /Try them one at a time|built feature|ready to try|It works/, `${JSON.stringify(exp)} ${url}`);
      assert.ok(!now.asked.some((path) => /kind=(issue|feature)/.test(path)), 'no extra list is read');
    }
  }
});

test('try it: with the switch off, Progress is drawn as today; on, it says how many things are ready to try', async (t) => {
  const p = await planner();
  const drawn = async (exp: unknown) => { const v = await view(t, p, `/p/${p.project.id}/progress`, exp); await v.until(() => v.text().includes('More about progress')); await v.settle(); return v; };
  p.feature('Rename a project');
  const today = (await drawn({ four_places: false })).markup();
  assert.equal((await drawn({ four_places: false, try_it: false })).markup(), today);
  assert.doesNotMatch(today, /ready to try/);
  // On, with one feature ready: one line above the groups, leading to the cards.
  let v = await drawn(ON);
  await v.until(() => v.text().includes('1 thing is ready to try'));
  const link = v.all().find((n) => n.nodeName === 'A' && n.textContent === '1 thing is ready to try');
  assert.equal(link.attributes.href, `/p/${p.project.id}/needs?try=1`);
  p.fix('Crash on start');
  v = await drawn(ON);
  await v.until(() => v.text().includes('2 things are ready to try'));
  // On, with nothing ready: nothing at all.
  const q = await planner();
  q.store.create({ kind: 'feature', project_id: q.project.id, data: { name: 'Only an idea' } });
  const none = await view(t, q, `/p/${q.project.id}/progress`, ON);
  await none.until(() => none.text().includes('More about progress'));
  await none.settle(200);
  assert.doesNotMatch(none.text(), /ready to try/);
});

test('try it: while the switch is still loading, ?try=1 shows the usual Loading screen, not the normal page first', async (t) => {
  const p = await planner();
  p.fix('Crash on start');
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`, 'loading');
  await v.settle();
  assert.equal(v.text(), 'Loading…');
  assert.deepEqual(v.net.sent, [], 'nothing is asked for yet');
  const plain = await view(t, p, `/p/${p.project.id}/needs`, 'loading');
  await plain.until(() => plain.text().includes('Fixes to retest'), 'without ?try=1 the page is as today');
});

test('try it: Needs you has the button with the number ready, and a line about built features; the list stays', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start');
  p.feature('Rename a project');
  const held = p.feature('Share a plan');
  p.store.create({ kind: 'issue', project_id: p.project.id, data: { name: 'Share button grey', feature_id: held.id } });
  const v = await view(t, p, `/p/${p.project.id}/needs`);
  await v.until(() => v.text().includes('Try them one at a time (2)'));
  const go = v.all().find((n) => n.nodeName === 'A' && n.textContent === 'Try them one at a time (2)');
  assert.equal(go.attributes.href, `/p/${p.project.id}/needs?try=1`);
  assert.match(go.attributes.class, /min-h-11/);
  assert.match(v.text(), /1 built feature can be tried\. 1 more waits for a fix first\./);
  const group = v.all().find((n) => n.attributes['aria-labelledby'] === 'retest-heading');
  assert.ok(group.all().some((n: any) => n.nodeName === 'A' && n.attributes.href === `/p/${p.project.id}/issues?issue=${crash.id}`), 'the list of fixes stays');
});

test('try it: only features ready still shows the button', async (t) => {
  const p = await planner();
  p.feature('Rename a project');
  const v = await view(t, p, `/p/${p.project.id}/needs`);
  await v.until(() => v.text().includes('Try them one at a time (1)'));
  assert.match(v.text(), /No fixes are waiting to be checked\./);
  assert.match(v.text(), /1 built feature can be tried\./);
});

test('try it: the extra lists failing leaves Fixes to retest exactly as today', async (t) => {
  const p = await planner();
  p.fix('Crash on start');
  const today = await view(t, p, `/p/${p.project.id}/needs`, { four_places: false });
  await today.until(() => today.text().includes('Fixes to retest'));
  await today.settle();
  const group = (v: Awaited<ReturnType<typeof view>>) => v.markup(v.all().find((n) => n.attributes['aria-labelledby'] === 'retest-heading'));
  const before = group(today);
  // Drawn with the switch on, but every read of the issue or feature list fails as if offline.
  const on = await view(t, p, `/p/${p.project.id}/needs`, ON, (m, path) => m === 'GET' && /kind=(issue|feature)/.test(path));
  await on.until(() => on.text().includes('Fixes to retest'));
  await on.settle(200);
  assert.equal(group(on), before);
});

test('try it: a fix: the card says what was wrong, how to see it and what Claude Code said; It works sends Verified with the version on screen and offers Undo', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start', { severity: 'High', problem: 'The app closes at once.', steps: '- Open the app\n- Press Start', expected: 'It opens.' });
  const typo = p.fix('Typo on login', { severity: 'Low' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  for (const words of ['Card 1 of 2', 'A fix', 'What was wrong', 'The app closes at once.', 'How to see it', 'Open the app', 'Press Start', 'What should happen', 'It opens.', 'Open the whole page'])
    assert.ok(v.text().includes(words), words);
  await v.until(() => v.text().includes('What Claude Code says it changed'));
  assert.match(v.text(), /Fixed it\. Open the page and try Crash on start\./);
  assert.doesNotMatch(v.text(), /Status Open → |Reason:/);
  const open = v.all().find((n) => n.nodeName === 'A' && n.textContent === 'Open the whole page');
  assert.equal(open.attributes.href, `/p/${p.project.id}/issues?issue=${crash.id}`);
  // Three named, finger-sized buttons, full width on a phone, pinned above the Four places bar.
  for (const name of ['It works', 'Something is wrong', 'Not now']) assert.match(v.button(name).attributes.class, /min-h-11 w-full/, name);
  const bar = v.button('It works').parentNode;
  assert.match(bar.attributes.class, /sticky bottom-3 !bottom-\[calc\(0\.75rem\+var\(--places-bar,0px\)\)\]/);
  focused.length = 0;
  await v.press('It works');
  const sent = v.posts();
  assert.deepEqual(sent.map((r) => [r.path, r.body]), [[`/api/entities/${crash.id}/status`, { status: 'Verified', confirmed: false, if_updated_at: crash.updated_at }]]);
  assert.equal(p.store.get(crash.id).status, 'Verified');
  await v.until(() => v.heading()?.textContent === 'Typo on login');
  assert.equal(focused.at(-1), v.heading(), 'the keyboard goes to the next card\'s heading');
  assert.match(v.text(), /“Crash on start” is now Verified\./);
  assert.ok(v.button('Undo'), 'Undo is offered');
  assert.match(v.text(), /Card 2 of 2/);
  void typo;
});

test('try it: Something is wrong on a fix sends Open, then the words, in that order', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start');
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('Something is wrong');
  assert.match(v.text(), /What do you see\?/);
  await v.press('Send it back');
  assert.deepEqual(v.posts(), [], 'an empty box sends nothing');
  assert.match(v.text(), /Write what you see first/);
  await v.type('It still closes after a second.');
  await v.press('Send it back');
  assert.deepEqual(v.posts().map((r) => [r.path, r.body]), [
    [`/api/entities/${crash.id}/status`, { status: 'Open', confirmed: false, if_updated_at: crash.updated_at }],
    [`/api/entities/${crash.id}/comments`, { body: 'It still closes after a second.' }],
  ]);
  assert.equal(p.store.get(crash.id).status, 'Open');
  await v.until(() => v.text().includes('You tried 1 thing. It went back to be fixed.'));
  assert.match(v.text(), /“Crash on start” is now Open\./);
  assert.ok(v.button('Undo'));
});

test('try it: when Open was saved but the words were not, the card and its words stay through the reload; pressing again sends only the words', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start', { severity: 'High' });
  p.fix('Typo on login', { severity: 'Low' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('Something is wrong');
  await v.type('It still closes.');
  v.net.fail = (m, path) => m === 'POST' && path.endsWith('/comments');
  await v.press('Send it back');
  await v.settle(200); // the lists are read again; the fix is no longer ready, but its card is still needed
  assert.equal(p.store.get(crash.id).status, 'Open');
  assert.equal(v.heading()?.textContent, 'Crash on start');
  assert.match(v.text(), /It is open again, but your words were not sent\. Press Send again\./);
  assert.equal(v.all().find((n) => n.nodeName === 'TEXTAREA').value, 'It still closes.');
  v.net.fail = () => false;
  const before = v.posts().length;
  await v.press('Send again');
  assert.deepEqual(v.posts().slice(before).map((r) => r.path), [`/api/entities/${crash.id}/comments`]);
  assert.ok(p.store.comments(crash.id).some((c) => c.body === 'It still closes.'));
  await v.until(() => v.heading()?.textContent === 'Typo on login');
});

test('try it: a feature: It works asks first in the usual words, Cancel sends nothing, Yes completes it with the version on screen', async (t) => {
  const p = await planner();
  const f = p.feature('Rename a project', { expected_result: 'The new name shows everywhere.', acceptance: 'Menu shows it\nTab title shows it', testing_plan: 'Rename, then reload.' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Rename a project');
  for (const words of ['A feature', 'What it should do', 'The new name shows everywhere.', 'How you know it works', 'Menu shows it', 'Tab title shows it', 'How to test it', 'Rename, then reload.']) assert.ok(v.text().includes(words), words);
  await v.press('It works');
  assert.match(v.text(), /Mark as completed\?/);
  assert.match(v.text(), /Nothing is marked completed automatically\. Please confirm that “Rename a project” is really finished\./);
  await v.press('Cancel');
  assert.deepEqual(v.posts(), []);
  assert.equal(p.store.get(f.id).status, 'Testing');
  await v.press('It works');
  await v.press('Yes, it is completed');
  assert.deepEqual(v.posts().map((r) => r.body), [{ status: 'Completed', confirmed: true, if_updated_at: f.updated_at }]);
  assert.equal(p.store.get(f.id).status, 'Completed');
  await v.until(() => v.text().includes('You tried 1 thing. It works.'));
  assert.ok(v.button('Undo'));
});

test('try it: Something is wrong on a feature creates one issue linked to it and leaves its status alone', async (t) => {
  const p = await planner();
  const part = p.store.create({ kind: 'part', project_id: p.project.id, data: { name: 'Settings' } });
  const f = p.feature('Rename a project', { part_id: part.id });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Rename a project');
  await v.press('Something is wrong');
  const words = 'The menu still shows the old name after I rename it and go back to the overview page\nIt is right after a reload.';
  await v.type(words);
  await v.press('Send it back');
  const sent = v.posts();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, '/api/entities');
  assert.equal(sent[0].body.kind, 'issue');
  assert.equal(sent[0].body.data.feature_id, f.id);
  assert.equal(sent[0].body.data.problem, words);
  assert.equal(sent[0].body.data.type, 'Bug');
  assert.ok(sent[0].body.data.name.length <= 80 && words.startsWith(sent[0].body.data.name.replace(/…$/, '')));
  assert.equal(p.store.get(f.id).status, 'Testing');
  const made = p.store.list({ project_id: p.project.id, kind: 'issue' });
  assert.equal(made.length, 1);
  assert.equal(made[0].data.part_id, part.id);
  await v.until(() => v.text().includes('You tried 1 thing. It went back to be fixed.'));
  assert.match(v.text(), /waits under Issues for Claude Code/);
  // The feature now waits for that fix, and can still be tried anyway.
  assert.match(v.text(), /Waiting for a fix first \(1\)/);
  assert.match(v.text(), /1 issue is not fixed yet/);
});

test('try it: a record changed somewhere else shows the newer text, says so, and saves nothing', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start', { problem: 'Old words.' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await sleep(5);
  p.store.update(crash.id, { data: { problem: 'Newer words.' } });
  await v.press('It works');
  assert.equal(p.store.get(crash.id).status, 'Fixed (needs retest)');
  assert.match(v.text(), /This was changed somewhere else\. Read it again, then choose\./);
  assert.match(v.text(), /Newer words\./);
  assert.doesNotMatch(v.text(), /Old words\./);
  // Choosing again now uses the newer version.
  await v.press('It works');
  assert.equal(p.store.get(crash.id).status, 'Verified');
});

test('try it: a double press sends once', async (t) => {
  const p = await planner();
  p.fix('Crash on start', { severity: 'High' }); p.fix('Typo on login', { severity: 'Low' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('It works', 2);
  assert.equal(v.posts().length, 1);
  await v.until(() => v.heading()?.textContent === 'Typo on login');
  assert.equal(p.store.get(p.store.list({ project_id: p.project.id, kind: 'issue' }).find((i) => i.title === 'Typo on login')!.id).status, 'Fixed (needs retest)');
});

test('try it: Not now sends nothing; skipped cards are offered once more at the end', async (t) => {
  const p = await planner();
  p.fix('Crash on start', { severity: 'High' }); p.fix('Typo on login', { severity: 'Low' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('Not now');
  await v.until(() => v.heading()?.textContent === 'Typo on login');
  await v.press('It works');
  await v.until(() => v.text().includes('You skipped 1. Look at it now?'));
  assert.match(v.text(), /You tried 1 thing\. It works\./);
  assert.equal(focused.at(-1), v.heading(), 'the keyboard goes to the closing heading');
  await v.press('Look at it now');
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('Not now');
  await v.until(() => v.text().includes('That was the last one'));
  assert.doesNotMatch(v.text(), /You skipped/);
  assert.equal(v.posts().length, 1, 'only It works sent anything');
});

test('try it: Undo puts the item back at the end, and the closing sentence no longer counts it', async (t) => {
  const p = await planner();
  const crash = p.fix('Crash on start', { severity: 'High' });
  p.fix('Typo on login', { severity: 'Low' });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  await v.press('It works');
  await v.until(() => v.heading()?.textContent === 'Typo on login');
  await sleep(5);
  await v.press('Undo');
  await v.until(() => p.store.get(crash.id).status === 'Fixed (needs retest)', 'Undo did not reach the planner');
  await v.settle(200);
  assert.equal(v.heading()?.textContent, 'Typo on login', 'the card on screen stays');
  await v.press('It works');
  await v.until(() => v.heading()?.textContent === 'Crash on start', 'the undone fix comes again, at the end');
  await v.press('Not now');
  await v.until(() => v.text().includes('That was the last one'));
  assert.match(v.text(), /You tried 1 thing\. It works\./);
});

test('try it: a feature card shows the approved text, not edits made since', async (t) => {
  const p = await planner();
  const f = p.feature('Rename a project', { expected_result: 'Approved words.' });
  p.store.update(f.id, { data: { expected_result: 'Unapproved edit.' } });
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Rename a project');
  assert.match(v.text(), /Approved words\./);
  assert.doesNotMatch(v.text(), /Unapproved edit\./);
});

test('try it: a card with no text says so; comments that cannot be read are said, the rest of the card stays', async (t) => {
  const p = await planner();
  const bare = p.store.create({ kind: 'issue', project_id: p.project.id, data: { name: 'Bare' } });
  p.store.setStatus(bare.id, 'Fixed (needs retest)');
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  v.net.fail = (m, path) => m === 'GET' && path.endsWith('/comments');
  await v.until(() => v.heading()?.textContent === 'Bare');
  assert.match(v.text(), /There is no description of how to try this\./);
  assert.ok(v.all().some((n) => n.nodeName === 'A' && n.textContent === 'Open the whole page'));
});

test('try it: nothing ready says so, with a way back to Needs you', async (t) => {
  const p = await planner();
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.text().includes('Nothing is waiting to be tried'));
  assert.ok(v.all().some((n) => n.nodeName === 'A' && n.textContent === 'Back to Needs you' && n.attributes.href === `/p/${p.project.id}/needs`));
});

test('try it: the Back button with typed words asks first, and without them does not', async (t) => {
  const p = await planner();
  p.fix('Crash on start');
  const v = await view(t, p, `/p/${p.project.id}/needs?try=1`);
  await v.until(() => v.heading()?.textContent === 'Crash on start');
  const back = { currentLocation: { pathname: `/p/${p.project.id}/needs`, search: '?try=1' }, nextLocation: { pathname: `/p/${p.project.id}/needs`, search: '' }, historyAction: 'POP' };
  assert.equal(blocksPage(back), false, 'nothing typed: Back just goes');
  await v.press('Something is wrong');
  assert.equal(blocksPage(back), false, 'an empty box: Back just goes');
  await v.type('It still closes.');
  assert.equal(blocksPage(back), true, 'typed words: Back asks first');
  assert.equal(blocksPage({ ...back, historyAction: 'PUSH' }), true, 'a link back to Needs you asks too');
  assert.equal(blocksPage({ ...back, nextLocation: { pathname: `/p/${p.project.id}/needs`, search: '?try=1' } }), false, 'staying on the cards does not');
  // It works, with words in the box, asks before they are lost.
  await v.press('It works');
  assert.deepEqual(v.posts(), []);
});
