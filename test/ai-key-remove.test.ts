// "Remove key" in Settings asks first. Run against an in-memory planner; nothing leaves the test.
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

const PASSWORD = 'correct horse battery';
const KEY = 'sk-ant-test-0123456789abcdWXYZ';

async function settings(t: TestContext, opts: { failRemoval?: boolean } = {}) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword(PASSWORD);
  const outside: unknown[] = [];
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl: async (url) => { outside.push(url); throw new Error('no outside calls in this test'); } });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  await app.request('/api/ai/settings', { method: 'POST', headers: { 'content-type': 'application/json', ...from, cookie }, body: JSON.stringify({ apiKey: KEY, enabled: true }) });
  /** Every request the screen makes to save assistant settings. */
  const posts: { apiKey?: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/ai/settings' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      if (opts.failRemoval) return new Response(JSON.stringify({ error: 'The planner could not remove the key. Try again.' }), { status: 500, headers: { 'content-type': 'application/json' } });
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; db.close(); assert.deepEqual(outside, []); });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const el = (test: (n: any) => boolean) => box.all().find(test) as any;
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const dialog = () => el((n) => n.attributes.role === 'dialog');
  const outer = (name: string) => el((n) => n.nodeName === 'BUTTON' && n.textContent === name && !dialog()?.all().includes(n));
  const inQuestion = (name: string) => dialog()?.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
  const press = (b: any) => act(async () => { props(b).onClick(); });
  const said = (role: 'status' | 'alert', text: string) => until(text, () => el((n) => n.attributes.role === role && n.textContent === text));
  await until('the Remove key button', () => outer('Remove key'));
  return { posts, props, until, el, said, dialog, outer, inQuestion, press };
}

test('pressing Remove key only asks: nothing is sent, and the question says what will happen', async (t) => {
  const p = await settings(t);
  assert.equal(p.dialog(), undefined);
  await p.press(p.outer('Remove key'));
  const q = p.dialog();
  assert.ok(q, 'a question is on screen');
  assert.deepEqual(p.posts, []);
  assert.equal(q.attributes['aria-modal'], 'true');
  for (const part of ['deleted from this planner', 'assistant switches off', 'saved conversations stay', 'paste a key']) assert.ok(q.textContent.includes(part), part);
  assert.equal(p.el((n) => n.attributes.role === 'status' && n.textContent.startsWith('Key removed')), undefined);
});

test('the question starts the keyboard on Cancel, and the danger button is the one that removes', async (t) => {
  const p = await settings(t);
  await p.press(p.outer('Remove key'));
  assert.equal(p.props(p.inQuestion('Cancel')).autoFocus, true);
  assert.equal(p.props(p.inQuestion('Remove key')).autoFocus, false);
  assert.match(p.inQuestion('Remove key').attributes.class ?? p.props(p.inQuestion('Remove key')).className, /bad|danger|red/);
  assert.equal(p.props(p.inQuestion('Remove key')).type, 'button');
});

test('Cancel sends nothing, closes the question and keeps the button', async (t) => {
  const p = await settings(t);
  await p.press(p.outer('Remove key'));
  await p.press(p.inQuestion('Cancel'));
  assert.equal(p.dialog(), undefined);
  assert.ok(p.outer('Remove key'), 'the button stays');
  assert.deepEqual(p.posts, []);
  assert.equal(p.el((n) => n.attributes.role === 'status' && n.textContent.startsWith('Key removed')), undefined);
});

test('confirming closes the question and sends exactly one empty key, then says so', async (t) => {
  const p = await settings(t);
  await p.press(p.outer('Remove key'));
  await p.press(p.inQuestion('Remove key'));
  // The question is already closed, so there is nothing left to press a second time.
  assert.equal(p.dialog(), undefined);
  await p.said('status', 'Key removed and assistant switched off.');
  assert.equal(p.dialog(), undefined);
  assert.deepEqual(p.posts, [{ apiKey: '' }]);
  await p.until('no Remove key button', () => !p.outer('Remove key'));
});

test('a failed removal shows the error and keeps the button', async (t) => {
  const p = await settings(t, { failRemoval: true });
  await p.press(p.outer('Remove key'));
  await p.press(p.inQuestion('Remove key'));
  await p.said('alert', 'The planner could not remove the key. Try again.');
  assert.equal(p.dialog(), undefined);
  assert.equal(p.posts.length, 1);
  assert.ok(p.outer('Remove key'));
  assert.equal(p.el((n) => n.attributes.role === 'status' && n.textContent.startsWith('Key removed')), undefined);
});
