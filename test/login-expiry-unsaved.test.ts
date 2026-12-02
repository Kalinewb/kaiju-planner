// When the login runs out during use (a request answers 401), the login screen comes up over the app: typed text is
// still there after logging in again, no plan stays on screen meanwhile, nothing is stored on the device, and an
// explicit Log out still clears everything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';
import { afterUnauthorized, keysOnlyForLogin } from '../web/src/login-expiry.ts';
import { api, mutations, readAgain, setUnauthorizedHandler } from '../web/src/api.ts';
import { finishLogOut } from '../web/src/log-out.ts';
import { LOGIN_TITLE } from '../web/src/page-title.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const coverFile: string = '../web/src/keep-under-login.tsx';
const uiFile: string = '../web/src/ui.tsx';
const { Login, RAN_OUT, TYPED_KEPT } = await import(appFile);
const { KeepUnderLogin } = await import(coverFile);
const { useTabTitle } = await import(uiFile);

const PLAN = 'Checkout flow: pay with a saved card';
const TYPED = 'Ask the bank about refunds before launch';

test('login expiry: a 401 during use keeps the screens; a 401 before logging in shows only the login screen', () => {
  assert.equal(afterUnauthorized('in'), 'expired');
  assert.equal(afterUnauthorized('expired'), 'expired', 'more 401s while logged out change nothing');
  for (const s of ['loading', 'out', 'offline'] as const) assert.equal(afterUnauthorized(s), 'out');
});

test('login expiry: the app reacts to a 401 with the kept-screens step, and logging in again reads every list again', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /setUnauthorizedHandler\(\(\) => setState\(afterUnauthorized\)\)/);
  assert.match(app, /<KeepUnderLogin out=\{expired\}/, 'the logged-in screens sit inside the cover');
  assert.match(app, /onDone=\{\(\) => \{ setState\('in'\); readAgain\(\); \}\}/);
  const before = mutations.n;
  readAgain();
  assert.equal(mutations.n, before + 1, 'every useAsync on screen reads again');
});

test('login expiry: the existing 401 signal is unchanged', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; setUnauthorizedHandler(() => {}); });
  globalThis.fetch = (async () => new Response('{"error":"Please log in."}', { status: 401 })) as typeof fetch;
  let calls = 0; setUnauthorizedHandler(() => { calls++; });
  await assert.rejects(api.list({}));
  assert.equal(calls, 1);
});

/** Throws on any use of device storage, and records it. */
function noStorage() {
  const touched: string[] = [];
  const trap = (name: string) => new Proxy({}, { get(_, key) { touched.push(`${name}.${String(key)}`); throw new Error(`${name} used`); } });
  const saved = { localStorage: (globalThis as any).localStorage, sessionStorage: (globalThis as any).sessionStorage, indexedDB: (globalThis as any).indexedDB };
  for (const name of Object.keys(saved)) Object.defineProperty(globalThis, name, { value: trap(name), configurable: true, writable: true });
  return { touched, restore: () => { for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); } };
}

/** Whether a node is out of sight: it, or something it sits in, is hidden. */
const outOfSight = (n: FakeNode | null): boolean => !!n && ('hidden' in n.attributes || outOfSight(n.parentNode));

test('login expiry: typed text survives logging in again; the plan is hidden while logged out; nothing is stored', async (t) => {
  const storage = noStorage(); t.after(storage.restore);
  const ctl: { type?: (s: string) => void; logOut?: (o: boolean) => void; retitle?: (s: string) => void } = {};
  let forms = 0;
  function Form() {
    const [text, setText] = useState(''); const [title, setTitle] = useState(PLAN);
    useState(() => { forms++; return null; });
    ctl.type = setText; ctl.retitle = setTitle;
    useTabTitle(title);
    return createElement('main', null, createElement('h1', null, PLAN), createElement('textarea', { 'aria-label': 'Notes', value: text, onChange: () => {} }));
  }
  function Harness() {
    const [out, setOut] = useState(false);
    ctl.logOut = setOut;
    const login = createElement(Login, { ranOut: { typed: true }, onDone: () => setOut(false) });
    return createElement(KeepUnderLogin, { out, login }, createElement(Form));
  }
  const page = await draw(t, createElement(Harness), (url) => (url.includes('/auth/status') ? { passwordSet: true, loggedIn: false, minPassword: 8 } : {}));
  const doc = (globalThis as any).document;
  const field = () => page.all().find((n) => n.nodeName === 'TEXTAREA')!;
  const loginButton = () => page.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Log in');
  // React writes a lone text straight into its element, so look at every node without children.
  const showing = (text: string) => page.all().some((n) => n.childNodes.length === 0 && n.textContent.includes(text) && !outOfSight(n));

  assert.equal(doc.title, PLAN);
  assert.ok(showing(PLAN) && !loginButton());
  const original = field();
  await act(async () => ctl.type!(TYPED));
  assert.equal(original.value, TYPED);

  // The login runs out.
  await act(async () => ctl.logOut!(true));
  await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  assert.ok(loginButton() && !outOfSight(loginButton()!), 'the login screen is shown');
  assert.equal(showing(PLAN), false, 'no plan is on screen');
  assert.ok(outOfSight(original), 'the form is out of sight');
  const cover = original.parentNode!.parentNode!;
  assert.equal(cover.attributes.class, 'hidden', 'not drawn, so not read aloud or reachable by keyboard either');
  assert.equal(doc.title, LOGIN_TITLE, 'the browser tab names the login screen');
  await act(async () => ctl.retitle!('Another secret plan'));
  assert.equal(doc.title, LOGIN_TITLE, 'a hidden screen does not rename the tab');
  assert.ok(showing(RAN_OUT), 'says what happened and what to do');
  assert.ok(showing(TYPED_KEPT), 'says the typed text is kept');
  assert.match(RAN_OUT, /log in again/);
  assert.equal(original.value, TYPED, 'typed text is still in memory');

  // Logging in again.
  await act(async () => ctl.logOut!(false));
  assert.equal(loginButton(), undefined, 'the login screen is gone');
  assert.equal(field(), original, 'the same form, not a new one');
  assert.equal(forms, 1, 'the form was never drawn afresh');
  assert.equal(field().value, TYPED, 'typed text is still there');
  assert.equal(outOfSight(field()), false);
  assert.equal(cover.attributes.class, 'contents', 'laid out as before');
  assert.ok(showing(PLAN));
  assert.equal(doc.title, 'Another secret plan', 'the tab names the page again');
  assert.deepEqual(storage.touched, [], 'no plan or typed text is stored on the device');
});

test('login expiry: the login screen says nothing about typed text when there is none', async (t) => {
  const page = await draw(t, createElement(Login, { ranOut: { typed: false }, onDone: () => {} }), () => ({ passwordSet: true, loggedIn: false }));
  assert.ok(page.textContent.includes(RAN_OUT));
  assert.equal(page.textContent.includes(TYPED_KEPT), false);
  const input = page.all().find((n) => n.nodeName === 'INPUT')!;
  const note = page.all().find((n) => n.attributes.id === input.attributes['aria-describedby'])!;
  assert.equal(note.textContent, RAN_OUT, 'the password field is described by what happened');
  const fresh = await draw(t, createElement(Login, { onDone: () => {} }), () => ({ passwordSet: true, loggedIn: false }));
  assert.equal(fresh.textContent.includes(RAN_OUT), false, 'a first login does not say the login ran out');
});

test('login expiry: while logged out, keys reach the login screen only', () => {
  const page = new EventTarget();
  let out = false;
  const stop = keysOnlyForLogin(page as any, () => out);
  let hidden = 0;
  page.addEventListener('keydown', () => { hidden++; }, true);
  page.dispatchEvent(new Event('keydown'));
  assert.equal(hidden, 1, 'logged in: the screens get their keys');
  out = true;
  const e = new Event('keydown', { cancelable: true });
  page.dispatchEvent(e);
  assert.equal(hidden, 1, 'logged out: a hidden panel cannot keep Tab or take Escape');
  assert.equal(e.defaultPrevented, false, 'typing, Tab and Enter still work on the login screen');
  stop();
  page.dispatchEvent(new Event('keydown'));
  assert.equal(hidden, 2);
});

test('login expiry: an explicit Log out still clears everything with a fresh page', async () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  const logOut = app.slice(app.indexOf('const logOut = '), app.indexOf('const quickAdd'));
  assert.match(logOut, /discard: unsaved\.discardAll/);
  assert.match(logOut, /leave: \(\) => \{ location\.href = '\/'; \}/, 'a page load drops everything in memory');
  const steps: string[] = [];
  await finishLogOut({ logout: async () => { steps.push('logout'); }, discard: () => steps.push('discard'), leave: () => steps.push('leave'), fail: () => steps.push('fail') });
  assert.deepEqual(steps, ['logout', 'discard', 'leave']);
});

test('login expiry: nothing here writes to device storage', () => {
  for (const file of ['../web/src/login-expiry.ts', '../web/src/keep-under-login.tsx']) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /localStorage|sessionStorage|indexedDB|caches\./, file);
  }
});
