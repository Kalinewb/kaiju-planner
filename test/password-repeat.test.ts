// Settings, Change password: the new password is typed twice; a mismatch sends nothing.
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
const MISMATCH = 'The two new passwords are not the same. Nothing was changed. Type them again.';

async function settings(t: TestContext, refuse = false) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword(OLD);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl: async () => { throw new Error('no outside calls in this test'); } });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const cookie = (await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: OLD }) })).headers.get('set-cookie')!.split(';')[0];
  const sent: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/auth/change-password') {
      sent.push(JSON.parse(String(init?.body)));
      if (refuse) return new Response(JSON.stringify({ error: 'The planner refused this change.' }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; db.close(); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const el = (test: (n: any) => boolean) => box.all().find(test) as any;
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const said = (role: 'status' | 'alert', text: string) => until(text, () => el((n) => n.attributes.role === role && n.textContent === text));
  const labelled = (label: string) => el((n) => n.nodeName === 'INPUT' && props(n)['aria-label'] === label);
  const button = () => el((n) => n.nodeName === 'BUTTON' && /^Change/.test(n.textContent));
  const type = (label: string, value: string) => act(async () => { props(labelled(label)).onChange({ target: { value } }); });
  const submit = () => act(async () => { props(el((n) => n.nodeName === 'FORM' && n.all().includes(labelled('Current password')))).onSubmit({ preventDefault() {} }); });
  const value = (label: string) => props(labelled(label)).value;
  await until('the settings page', () => labelled('Repeat new password'));
  return { sent, props, el, said, labelled, button, type, submit, value };
}

test('the repeat box is a hidden new-password box and the button stays disabled until all three are filled', async (t) => {
  const p = await settings(t);
  const repeat = p.labelled('Repeat new password');
  assert.equal(p.props(repeat).type, 'password');
  assert.equal(p.props(repeat).autoComplete, 'new-password');
  await p.type('Current password', OLD);
  await p.type('New password', NEW);
  assert.equal(p.props(p.button()).disabled, true, 'repeat box empty');
  await p.type('Repeat new password', NEW);
  assert.equal(p.props(p.button()).disabled, false);
});

test('two different new passwords send nothing, say so, and keep the current password typed', async (t) => {
  const p = await settings(t);
  await p.type('Current password', OLD);
  await p.type('New password', NEW);
  await p.type('Repeat new password', NEW + 'x');
  await p.submit();
  await p.said('alert', MISMATCH);
  assert.deepEqual(p.sent, []);
  assert.equal(p.value('Current password'), OLD);
  assert.equal(p.el((n) => n.attributes.role === 'status' && n.textContent.startsWith('Password changed')), undefined);
});

test('matching passwords send one request with only current and next, then show the message and empty all three boxes', async (t) => {
  const p = await settings(t);
  await p.type('Current password', OLD);
  await p.type('New password', NEW);
  await p.type('Repeat new password', NEW);
  await p.submit();
  await p.said('status', 'Password changed. Other devices were logged out.');
  assert.deepEqual(p.sent, [{ current: OLD, next: NEW }]);
  for (const label of ['Current password', 'New password', 'Repeat new password']) assert.equal(p.value(label), '', label);
  assert.equal(p.el((n) => n.attributes.role === 'alert' && n.textContent), undefined);
});

test('a refusal from the planner for matching passwords is shown in the form alert', async (t) => {
  const p = await settings(t, true);
  await p.type('Current password', OLD);
  await p.type('New password', NEW);
  await p.type('Repeat new password', NEW);
  await p.submit();
  await p.said('alert', 'The planner refused this change.');
  assert.equal(p.sent.length, 1);
  assert.equal(p.value('Repeat new password'), NEW);
});
