// The login screen on screen: it says why a login was refused, lets you try again, and lets you in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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

const appFile: string = '../web/src/App.tsx';
const { Login } = await import(appFile);

const PW = 'correct horse battery';
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws the login screen over a real planner, whose clock stands still so a lockout keeps its words. */
async function loginScreen(t: { after(f: () => unknown): void }) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(() => 1_000_000_000_000) });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-forwarded-for': '192.168.1.5' } });
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  let done = 0;
  await act(async () => root.render(createElement(Login, { onDone: () => { done++; } })));

  const find = (name: string) => box.all().filter((n) => n.nodeName === name);
  /** Types the password and sends the form, as pressing Enter or "Log in" does. */
  const logIn = async (password: string) => {
    const [input] = find('INPUT');
    input.value = password;
    await act(async () => props(input).onChange({ target: input }));
    await act(async () => { await props(find('FORM')[0]).onSubmit({ preventDefault() {} }); });
  };
  const alerts = () => box.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent);
  const canLogIn = () => {
    const button = find('BUTTON').find((b) => b.textContent === 'Log in');
    return !!button && !props(button).disabled;
  };
  return { logIn, alerts, canLogIn, done: () => done };
}

test('a wrong password is named on screen and can be tried again, until the login locks and says for how long', async (t) => {
  const p = await loginScreen(t);
  // The server allows five wrong passwords before it locks the address.
  for (let i = 0; i < 5; i++) {
    await p.logIn('bad guess');
    assert.deepEqual(p.alerts(), ['Wrong password.']);
    assert.equal(p.done(), 0);
    assert.ok(p.canLogIn(), 'Log in is enabled again');
  }
  await p.logIn('bad guess');
  assert.deepEqual(p.alerts(), ['Too many wrong passwords. Try again in 1 minute.']);
  assert.equal(p.done(), 0);
  assert.ok(p.canLogIn(), 'Log in is enabled again');
});

test('the right password after a wrong one takes the message away and logs in once', async (t) => {
  const p = await loginScreen(t);
  await p.logIn('bad guess');
  assert.deepEqual(p.alerts(), ['Wrong password.']);
  await p.logIn(PW);
  assert.deepEqual(p.alerts(), []);
  assert.equal(p.done(), 1);
});
