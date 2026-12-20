// On "Needs you" the keyboard keeps its place through Approve and No: on the row while the request runs, back on the
// pressed button if it failed, on the next draft's tick box after it worked. Drawn into a fake page that tracks focus.
import { test } from 'node:test';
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

// A page that knows where the keyboard is, as a browser does: only things that can take it do, a switched-off button
// loses it (the worst case of what browsers do), and so does anything taken off the page.
const doc: any = new FakeNode(9, '#document', null);
let active: FakeNode | null = null;
const inside = (root: FakeNode, n: FakeNode | null) => !!n && (n === root || root.all().includes(n));
Object.defineProperties(FakeNode.prototype, {
  id: { get(this: FakeNode) { return this.attributes.id ?? ''; } },
  disabled: { get(this: FakeNode) { return 'disabled' in this.attributes; } },
  isConnected: { get(this: FakeNode) { let n: FakeNode | null = this; while (n && n !== doc) n = n.parentNode; return n === doc; } },
});
Object.assign(FakeNode.prototype, {
  scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return inside(this, n); }, querySelector: () => null, querySelectorAll: () => [],
  focus(this: FakeNode) {
    const canTakeIt = ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(this.nodeName) || 'tabindex' in this.attributes;
    if (canTakeIt && !('disabled' in this.attributes) && (this as any).isConnected) active = this;
  },
});
const protoRemove = FakeNode.prototype.removeChild;
FakeNode.prototype.removeChild = function (this: FakeNode, n: FakeNode) { if (inside(n, active)) active = null; return protoRemove.call(this, n); };
const protoSet = FakeNode.prototype.setAttribute;
FakeNode.prototype.setAttribute = function (this: FakeNode, k: string, v: string) { protoSet.call(this, k, v); if (k === 'disabled' && this === active) active = null; };
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.getElementById = (id: string) => doc.all().find((n: FakeNode) => n.attributes.id === id) ?? null;
doc.body = doc.createElement('body');
doc.appendChild(doc.body);
Object.defineProperty(doc, 'activeElement', { get: () => active ?? doc.body });
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const { NeedsYou } = await import('../web/src/needs.tsx');

async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const request = async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const draft = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name, description: `Text of ${name}` } });
  return { project, a: draft('Draft A'), b: draft('Draft B'), c: draft('Draft C'), request };
}

/** Draws "Needs you" with Draft A, B and C. `server.hold` keeps every change waiting until `answer()`; `server.fail` makes changes fail (with both, they fail at `answer()`). */
async function screen(t: TestContext) {
  // Messages close themselves after some seconds; the test must not wait for that.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  const server = { hold: false, fail: false };
  const waiting: (() => void)[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const change = (init?.method ?? 'GET') !== 'GET';
    if (change && server.hold) await new Promise<void>((go) => waiting.push(go));
    if (change && server.fail) throw new TypeError('fetch failed');
    return p.request(url, init);
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; active = null; });
  // Lets requests be answered, and runs the short wait api.ts has before every list reloads.
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise<void>((done) => setImmediate(done)); t.mock.timers.tick(100); });
  };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project: p.project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: string, match: (n: any) => boolean) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && match(n));
    assert.ok(found, `no ${what} on screen: ${box.textContent}`);
    return found;
  };
  const byId = (id: string) => find(`element ${id}`, (n) => n.attributes.id === id);
  const button = (name: string) => find(`button "${name}"`, (n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
  return {
    ...p, server,
    /** The keyboard is on this button, as it is when it is pressed with it. Then it is pressed. */
    press: async (name: string) => { const b = button(name); await act(async () => b.focus()); await act(async () => { props(b).onClick(); }); await settle(); },
    /** Presses a button in a question, where the keyboard already is. */
    answerQuestion: async (name: string) => { await act(async () => { props(button(name)).onClick(); }); await settle(); },
    tick: (name: string) => act(async () => props(find(`tick box for ${name}`, (n) => n.attributes['aria-label'] === `Select ${name}`)).onChange()),
    /** Lets the oldest waiting change be answered. */
    answer: async () => { waiting.shift()!(); await settle(); },
    /** The person puts the keyboard in the search box. */
    goToSearch: () => act(async () => find('search box', (n) => n.attributes['aria-label'] === 'Search drafts').focus()),
    /** Where the keyboard is: the id of the element, or "page" when it is nowhere in particular. */
    at: (): string => (active ? active.attributes.id ?? active.nodeName : 'page'),
    byId,
    said: (role: string): string => box.all().filter((n: any) => n.nodeType === 1 && n.attributes.role === role).map((n: any) => n.textContent).join(' | '),
    text: (): string => box.textContent,
  };
}

test('focus: while Approve runs the keyboard stays on the row, and after it worked it is on the next draft\'s tick box', async (t) => {
  const s = await screen(t);
  s.server.hold = true;
  await s.press('Approve Draft A');
  assert.equal(s.at(), `row-${s.a.id}`);
  // Said to screen readers in the status line.
  assert.match(s.said('status'), /Approving “Draft A”…/);
  await s.answer();
  assert.equal(s.at(), `pick-${s.b.id}`);
  assert.ok(!s.text().includes('Approving'));
});

test('focus: when the request fails the pressed button gets the keyboard back, enabled, with the problem in an alert', async (t) => {
  const s = await screen(t);
  s.server.fail = true;
  await s.press('Approve Draft B');
  assert.equal(s.at(), `approve-${s.b.id}`);
  assert.ok(s.said('alert').length > 0, 'nothing was announced');
  assert.ok(!('disabled' in s.byId(`approve-${s.b.id}`).attributes));
  await s.press('Say no to Draft B');
  assert.equal(s.at(), `no-${s.b.id}`);
  assert.ok(s.said('alert').length > 0);
});

test('focus: after the last draft the keyboard goes to the one before, and when none is left to the page heading', async (t) => {
  const s = await screen(t);
  await s.press('Approve Draft C');
  assert.equal(s.at(), `pick-${s.b.id}`);
  await s.press('Approve Draft B');
  assert.equal(s.at(), `pick-${s.a.id}`);
  await s.press('Approve Draft A');
  assert.equal(s.at(), 'needs-heading');
  assert.equal(s.byId('needs-heading').textContent, 'Needs you');
});

test('focus: No moves the keyboard the same way, to the next draft', async (t) => {
  const s = await screen(t);
  s.server.hold = true;
  await s.press('Say no to Draft A');
  assert.equal(s.at(), `row-${s.a.id}`);
  assert.match(s.said('status'), /Saying no to “Draft A”…/);
  await s.answer();
  assert.equal(s.at(), `pick-${s.b.id}`);
});

test('focus: a person who moved the keyboard somewhere else while it ran is left where they went, after success and after failure', async (t) => {
  const s = await screen(t);
  s.server.hold = true;
  await s.press('Approve Draft A');
  await s.goToSearch();
  await s.answer();
  assert.equal(s.at(), 'INPUT');
  // The same for one that fails: it is still running when the person moves, and only then fails.
  s.server.fail = true;
  for (const [press, button] of [['Approve Draft B', `approve-${s.b.id}`], ['Say no to Draft B', `no-${s.b.id}`]]) {
    await s.press(press);
    assert.equal(s.at(), `row-${s.b.id}`);
    await s.goToSearch();
    assert.ok('disabled' in s.byId(button).attributes, 'the request is not running any more');
    await s.answer();
    assert.ok(s.said('alert').length > 0, 'the request did not fail');
    assert.ok(!('disabled' in s.byId(button).attributes));
    assert.equal(s.at(), 'INPUT');
  }
});

test('focus: an earlier request ending does not move the keyboard off the row of the one pressed after it', async (t) => {
  const s = await screen(t);
  s.server.hold = true;
  await s.press('Approve Draft A');
  await s.press('Approve Draft B');
  assert.equal(s.at(), `row-${s.b.id}`);
  await s.answer();
  assert.ok(!s.text().includes('Draft A'), 'Draft A is still listed');
  assert.equal(s.at(), `row-${s.b.id}`);
  await s.answer();
  assert.equal(s.at(), `pick-${s.c.id}`);
});

test('focus: Approve selected keeps the keyboard on a ticked row while it runs, then goes to the next draft', async (t) => {
  const s = await screen(t);
  await s.tick('Draft A');
  await s.tick('Draft B');
  s.server.hold = true;
  await s.press('Approve selected');
  await s.answerQuestion('Yes, approve 2');
  assert.equal(s.at(), `row-${s.a.id}`);
  assert.match(s.said('status'), /Approving 2 items…/);
  await s.answer();
  assert.equal(s.at(), `pick-${s.c.id}`);
});

test('focus: when Approve selected fails the keyboard goes back to the button', async (t) => {
  const s = await screen(t);
  await s.tick('Draft A');
  s.server.fail = true;
  await s.press('Approve selected');
  await s.answerQuestion('Yes, approve 1');
  assert.equal(s.at(), 'needs-approve-selected');
  assert.ok(s.said('alert').length > 0);
});

test('focus: Say no to selected keeps the keyboard on a row that is still listed while it goes through the drafts one by one', async (t) => {
  const s = await screen(t);
  await s.tick('Draft A');
  await s.tick('Draft B');
  s.server.hold = true;
  await s.press('Say no to selected');
  await s.answerQuestion('Yes, say no to 2');
  assert.equal(s.at(), `row-${s.a.id}`);
  // Draft A is done and the list is read again, so its row is gone while Draft B is still being dealt with.
  await s.answer();
  assert.ok(!s.text().includes('Select Draft A'), 'Draft A is still listed');
  assert.equal(s.at(), `row-${s.b.id}`);
  await s.answer();
  assert.equal(s.at(), `pick-${s.c.id}`);
});

test('focus: when Say no to selected fails for every draft the keyboard goes to a draft that is still listed', async (t) => {
  const s = await screen(t);
  await s.tick('Draft B');
  s.server.fail = true;
  await s.press('Say no to selected');
  await s.answerQuestion('Yes, say no to 1');
  // Its tick is cleared, so the button is switched off: the keyboard goes to the draft itself.
  assert.equal(s.at(), `pick-${s.b.id}`);
  assert.ok(s.said('alert').length > 0);
});
