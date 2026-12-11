// The password form and the Remove key button in Settings, run against a real planner so the effect is checked, not only the message.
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
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { SettingsPage } = await import('../web/src/pages-misc.tsx');

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const OLD = 'correct horse battery';
const NEW = 'purple staple window';
const KEY = 'sk-ant-test-0123456789abcdWXYZ';

async function settings(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword(OLD);
  const outside: unknown[] = [];
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl: async (url) => { outside.push(url); throw new Error('no outside calls in this test'); } });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = (password: string) => app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password }) });
  let cookie = (await login(OLD)).headers.get('set-cookie')!.split(';')[0];
  /** The bodies the screen sent to change the password. */
  const sent: unknown[] = [];
  const realFetch = globalThis.fetch;
  // Like a browser: send the login cookie and keep the new one a password change hands back.
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/auth/change-password') sent.push(JSON.parse(String(init?.body)));
    const res = await app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return res;
  };
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
    db.close();
    assert.deepEqual(outside, []);
  });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  /** Waits until `get` finds something on the screen. */
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const el = (test: (n: any) => boolean) => box.all().find(test) as any;
  const said = (role: 'status' | 'alert', text: string) => until(text, () => el((n) => n.attributes.role === role && n.textContent === text));
  const button = (name: string) => el((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const labelled = (label: string) => el((n) => n.nodeName === 'INPUT' && props(n)['aria-label'] === label);
  const keyField = () => el((n) => n.nodeName === 'INPUT' && props(n).id === 'aikey');
  const use = () => el((n) => n.nodeName === 'LABEL' && n.textContent.trim() === 'Use the Claude assistant')?.all().find((n: any) => n.nodeName === 'INPUT');
  const type = (field: any, value: string) => act(async () => { props(field).onChange({ target: { value } }); });
  const submit = (field: any) => act(async () => { props(el((n) => n.nodeName === 'FORM' && n.all().includes(field))).onSubmit({ preventDefault() {} }); });
  const changePassword = async (current: string, next: string) => {
    await type(labelled('Current password'), current);
    await type(labelled('New password'), next);
    await type(labelled('Repeat new password'), next);
    assert.equal(props(button('Change password')).disabled, false);
    await submit(labelled('Current password'));
  };
  const signedIn = async (as = cookie) => (await app.request('/api/ai/status', { headers: { ...from, cookie: as } })).status;
  const aiStatus = async () => (await app.request('/api/ai/status', { headers: { ...from, cookie } })).json() as Promise<{ hasKey: boolean; enabled: boolean; keyHint?: string }>;

  await until('the settings page', () => labelled('Current password') && keyField());
  return { db, login, sent, props, until, el, said, button, labelled, keyField, use, type, submit, changePassword, signedIn, aiStatus };
}

test('changing the password sends both passwords the right way round, says so and empties the boxes', async (t) => {
  const p = await settings(t);
  const otherDevice = (await p.login(OLD)).headers.get('set-cookie')!.split(';')[0];
  assert.equal(await p.signedIn(otherDevice), 200);

  await p.changePassword(OLD, NEW);
  await p.said('status', 'Password changed. Other devices were logged out.');
  assert.deepEqual(p.sent, [{ current: OLD, next: NEW }]);
  for (const label of ['Current password', 'New password']) {
    assert.equal(p.props(p.labelled(label)).value, '');
    assert.equal(p.labelled(label).value, '');
  }
  assert.equal((await p.login(NEW)).status, 200);
  assert.equal((await p.login(OLD)).status, 401);
  assert.equal(await p.signedIn(otherDevice), 401, 'the other device is logged out');
  assert.equal(await p.signedIn(), 200, 'this browser stays logged in');
});

for (const [why, current, next, message] of [
  ['a wrong current password', 'not the password', NEW, 'Your current password is wrong.'],
  ['a new password that is too short', OLD, 'short', 'The new password must be at least 12 characters.'],
] as const) {
  test(`${why} shows the planner's message and keeps what was typed`, async (t) => {
    const p = await settings(t);
    await p.changePassword(current, next);
    await p.said('alert', message);
    assert.equal(p.props(p.labelled('Current password')).value, current);
    assert.equal(p.props(p.labelled('New password')).value, next);
    assert.equal(p.el((n) => n.attributes.role === 'status' && n.textContent.startsWith('Password changed')), undefined);
    assert.equal((await p.login(OLD)).status, 200, 'the password is unchanged');
  });
}

test('Remove key deletes the stored key, switches the assistant off and says so', async (t) => {
  const p = await settings(t);
  await p.type(p.keyField(), KEY);
  await p.submit(p.keyField());
  await p.said('status', 'Key saved. Now switch the assistant on.');
  await p.until('the box ready to tick', () => p.use() && !p.props(p.use()).disabled);
  await act(async () => { p.props(p.use()).onChange({ target: { checked: true } }); });
  await p.said('status', 'Assistant switched on.');
  const stored = () => p.db.prepare('SELECT value FROM settings').all().some((row) => row.value === KEY);
  assert.equal(stored(), true);
  assert.equal((await p.aiStatus()).enabled, true);

  await act(async () => { p.props(p.button('Remove key')).onClick(); });
  // The question comes first; the key goes only when it is answered.
  await act(async () => { p.props(p.el((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Remove key' && p.el((d: any) => d.attributes.role === 'dialog')?.all().includes(n))).onClick(); });
  await p.said('status', 'Key removed and assistant switched off.');
  assert.equal(stored(), false, 'the key is gone from the database');
  const after = await p.aiStatus();
  assert.equal(after.hasKey, false);
  assert.equal(after.enabled, false);
  await p.until('the box unticked and locked', () => !p.props(p.use()).checked && p.props(p.use()).disabled);
  await p.until('no Remove key button', () => !p.button('Remove key'));
});
