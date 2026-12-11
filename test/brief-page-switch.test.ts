// The 'Brief as a page' switch in Settings → Experimental, pressed on screen against a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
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
const file = (name: string): string => `../web/src/${name}`;
const { ExperimentalSettings } = await import(file('pages-misc.tsx'));

test('brief as a page switch: off by default, and pressing it turns on only that setting', async (t) => {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const before = await api.experimental();
  assert.equal(before.brief_page, false);

  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(ExperimentalSettings as FunctionComponent)));
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const row = () => box.all().find((n: any) => n.nodeName === 'LABEL' && n.textContent.startsWith('Brief as a page.'));
  for (let i = 0; i < 200 && !row(); i++) await settle();
  assert.ok(row(), `not on screen: ${box.textContent}`);
  const input = () => row()!.all().find((n: any) => n.nodeName === 'INPUT') as any;
  const props = () => input()[Object.keys(input()).find((k) => k.startsWith('__reactProps'))!];
  assert.equal(props().role, 'switch');
  assert.equal(props().checked, false);

  await act(async () => props().onChange({ target: { checked: true } }));
  for (let i = 0; i < 200 && !props().checked; i++) await settle();
  assert.equal(props().checked, true);
  assert.match(box.textContent, /Brief as a page switched on\./);
  assert.deepEqual(await api.experimental(), { ...before, brief_page: true });
});
