// Settings: the password boxes and the token name box each have a visible label that stays while typing,
// the minimum length stays under the new password box, and Change password cannot be sent twice at once.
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
const FIELDS = [['current-password', 'Current password'], ['new-password', 'New password'], ['token-name', 'Token name']] as const;

/** Settings against a real planner; `hold` keeps the change-password answer back until `release` is called. */
async function settings(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword(OLD);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl: async () => { throw new Error('no outside calls in this test'); } });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  let cookie = (await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: OLD }) })).headers.get('set-cookie')!.split(';')[0];
  const sent: unknown[] = [];
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/auth/change-password') { sent.push(JSON.parse(String(init?.body))); await held; }
    const res = await app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return res;
  };
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { release(); await act(async () => root.unmount()); globalThis.fetch = realFetch; db.close(); });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const el = (test: (n: any) => boolean) => box.all().find(test) as any;
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const byId = (id: string) => el((n) => n.nodeName === 'INPUT' && props(n).id === id);
  const labelFor = (id: string) => el((n) => n.nodeName === 'LABEL' && props(n).htmlFor === id);
  const type = (field: any, value: string) => act(async () => { props(field).onChange({ target: { value } }); });
  const submit = (field: any) => act(async () => { props(el((n) => n.nodeName === 'FORM' && n.all().includes(field))).onSubmit({ preventDefault() {} }); });
  /** The one button inside the form that holds the new password box. */
  const passwordButton = () => el((n) => n.nodeName === 'FORM' && n.all().includes(byId('new-password'))).all().find((n: any) => n.nodeName === 'BUTTON');
  await until('the settings page', () => byId('current-password') && byId('token-name') && el((n) => n.attributes.id === 'new-password-hint' && /\d/.test(n.textContent)));
  return { props, el, until, byId, labelFor, type, submit, passwordButton, sent, release };
}

for (const [id, name] of FIELDS) {
  test(`settings labels: the ${name} box has a visible <label htmlFor="${id}"> with its name, not just a placeholder`, async (t) => {
    const p = await settings(t);
    const input = p.byId(id);
    assert.ok(input, `an input with id "${id}"`);
    const label = p.labelFor(id);
    assert.ok(label, `a <label htmlFor="${id}">`);
    assert.equal(label.textContent.trim(), name);
    const placeholder = p.props(input).placeholder as string | undefined;
    assert.ok(!placeholder || placeholder !== name, 'the placeholder is not the only place the name is written');
  });
}

test('settings labels: the password boxes keep their autocomplete hints and have no placeholder as their name', async (t) => {
  const p = await settings(t);
  assert.equal(p.props(p.byId('current-password')).autoComplete, 'current-password');
  assert.equal(p.props(p.byId('new-password')).autoComplete, 'new-password');
  for (const id of ['current-password', 'new-password']) assert.equal(p.props(p.byId(id)).placeholder, undefined, id);
});

test('settings labels: the minimum length is shown under the new password box and linked by aria-describedby', async (t) => {
  const p = await settings(t);
  const input = p.byId('new-password');
  const hintId = p.props(input)['aria-describedby'] as string;
  assert.ok(hintId, 'the new password box has aria-describedby');
  const hint = p.el((n) => n.attributes.id === hintId);
  assert.ok(hint, `an element with id "${hintId}"`);
  assert.equal(hint.textContent, 'At least 12 characters');
  // Typing does not hide it.
  await p.type(input, 'abc');
  assert.equal(p.el((n) => n.attributes.id === hintId)?.textContent, 'At least 12 characters');
});

test('settings labels: while the change is sent the button reads "Changing…" and is disabled, and a second press sends nothing', async (t) => {
  const p = await settings(t);
  await p.type(p.byId('current-password'), OLD);
  await p.type(p.byId('new-password'), NEW);
  await p.type(p.byId('repeat-new-password'), NEW);
  assert.equal(p.passwordButton().textContent, 'Change password');
  assert.equal(p.props(p.passwordButton()).disabled, false);
  await p.submit(p.byId('current-password'));
  assert.equal(p.passwordButton().textContent, 'Changing…');
  assert.equal(p.props(p.passwordButton()).disabled, true);
  await p.submit(p.byId('current-password'));
  assert.equal(p.sent.length, 1, 'the second press sent nothing');
  p.release();
  await p.until('the changed message', () => p.el((n) => n.attributes.role === 'status' && n.textContent === 'Password changed. Other devices were logged out.'));
  assert.equal(p.passwordButton().textContent, 'Change password');
  assert.equal(p.sent.length, 1);
});
