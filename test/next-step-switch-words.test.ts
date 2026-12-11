// The 'Next step' switch in Settings → Experimental says, on screen, that the card shows once the project description is approved.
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

test('next step switch: the sentence on screen says the card shows once the description is approved', async (t) => {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });

  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(ExperimentalSettings as FunctionComponent)));
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const row = () => box.all().find((n: any) => n.nodeName === 'LABEL' && n.textContent.startsWith('Next step.'));
  for (let i = 0; i < 200 && !row(); i++) await settle();
  assert.ok(row(), `not on screen: ${box.textContent}`);
  assert.equal(
    row()!.textContent,
    "Next step. Each project shows what to do next, with one button that takes you there. It shows once you have approved the project's description.",
  );
});
