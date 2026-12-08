// The assistant card in Settings: save a key, switch the assistant on and off, choose a model, and be told why a key was refused.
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

const KEY = 'sk-ant-test-0123456789abcdWXYZ';

async function settings(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const outside: unknown[] = [];
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl: async (url) => { outside.push(url); throw new Error('no outside calls in this test'); } });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const headers = { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } });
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
  const field = () => el((n) => n.nodeName === 'INPUT' && props(n).id === 'aikey');
  const saveButton = () => el((n) => n.nodeName === 'BUTTON' && n.textContent === 'Save key');
  const use = () => el((n) => n.nodeName === 'LABEL' && n.textContent.trim() === 'Use the Claude assistant')?.all().find((n: any) => n.nodeName === 'INPUT');
  const model = () => el((n) => n.nodeName === 'SELECT' && props(n).id === 'aimodel');
  const type = (value: string) => act(async () => { props(field()).onChange({ target: { value } }); });
  const save = () => act(async () => { props(el((n) => n.nodeName === 'FORM' && n.all().includes(field()))).onSubmit({ preventDefault() {} }); });
  const tick = (checked: boolean) => act(async () => { props(use()).onChange({ target: { checked } }); });
  const status = async () => (await app.request('/api/ai/status', { headers })).json() as Promise<{ hasKey: boolean; enabled: boolean; model: string; models: string[] }>;
  /** Everything a person could read or find on the page: text, attributes and what is in the fields. */
  const shown = () => [box.textContent, ...box.all().flatMap((n: any) => [n.value, ...Object.values(n.attributes)])].join('\n');

  await until('the assistant card', field);
  return { until, props, said, field, saveButton, use, model, type, save, tick, status, shown, el };
}

/** Saves the test key through the screen and waits for the card to show it was kept. */
async function withKey(t: TestContext) {
  const p = await settings(t);
  await p.type(KEY);
  await p.save();
  await p.said('status', 'Key saved. Now switch the assistant on.');
  await p.until('the box ready to tick', () => p.use() && !p.props(p.use()).disabled);
  return p;
}

test('with no key the assistant cannot be switched on and an empty field cannot be saved', async (t) => {
  const p = await settings(t);
  assert.equal(p.props(p.use()).disabled, true);
  assert.equal(p.props(p.use()).checked, false);
  assert.equal(p.props(p.saveButton()).disabled, true);
  await p.type('   ');
  assert.equal(p.props(p.saveButton()).disabled, true);
  await p.type(KEY);
  assert.equal(p.props(p.saveButton()).disabled, false);
});

test('a badly formed key shows why it was refused and nothing is saved', async (t) => {
  const p = await settings(t);
  await p.type('not-a-key');
  await p.save();
  await p.said('alert', 'That does not look like an Anthropic API key (it should start with "sk-ant-").');
  assert.equal((await p.status()).hasKey, false);
  assert.equal(p.props(p.use()).disabled, true);
  assert.doesNotMatch(p.shown(), /Key saved/);
});

test('a saved key empties the field and shows only its ending', async (t) => {
  const p = await withKey(t);
  await p.until('the ending of the key', () => p.el((n) => n.nodeName === 'CODE' && n.textContent === '…WXYZ'));
  assert.equal(p.props(p.field()).value, '');
  assert.equal(p.field().value, '');
  assert.ok(!p.shown().includes(KEY));
  assert.ok(!p.shown().includes(KEY.slice(0, -4)));
  assert.equal((await p.status()).hasKey, true);
});

test('ticking the box switches the assistant on and unticking switches it off', async (t) => {
  const p = await withKey(t);
  assert.equal((await p.status()).enabled, false);

  await p.tick(true);
  await p.said('status', 'Assistant switched on.');
  await p.until('the box ticked', () => p.props(p.use()).checked);
  assert.equal((await p.status()).enabled, true);

  await p.tick(false);
  await p.said('status', 'Assistant switched off.');
  await p.until('the box unticked', () => !p.props(p.use()).checked);
  assert.equal((await p.status()).enabled, false);
});

test('choosing another model saves it', async (t) => {
  const p = await settings(t);
  const before = await p.status();
  const other = before.models.find((m) => m !== before.model)!;
  assert.ok(other, 'there is another model to choose');
  await act(async () => { p.props(p.model()).onChange({ target: { value: other } }); });
  await p.said('status', 'Model saved.');
  await p.until('the chosen model', () => p.props(p.model()).value === other);
  assert.equal((await p.status()).model, other);
});
