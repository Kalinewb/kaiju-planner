// Settings → Experimental: the "switched on" message appears right under the switch that was pressed,
// in a live region that is already on the page, so it is seen on a phone and announced to screen readers.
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
import { FakeNode } from './fake-page.ts';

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
const { ExperimentalSettings } = await import('../web/src/pages-misc.tsx');

type T = { after(f: () => unknown): void };
async function screen(t: T, failSaves = false) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (failSaves && init?.method === 'POST' && String(url).endsWith('/api/experimental')) throw new Error('Network down');
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(ExperimentalSettings as FunctionComponent)));
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const until = async <V>(what: () => V | undefined): Promise<V> => {
    for (let i = 0; i < 300; i++) { const v = what(); if (v) return v; await settle(); }
    return assert.fail(`not on screen: ${box.textContent}`);
  };
  const input = (name: string) => box.all().find((n: any) => n.nodeName === 'INPUT' && n.attributes.role === 'switch'
    && n.parentNode.all().some((c: any) => c.nodeName === 'STRONG' && c.textContent.startsWith(name)));
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  // A switch's label and the words about it sit side by side in the list; `after` is what follows the label.
  const labelOf = (n: any) => n.parentNode;
  const after = (name: string, steps: number) => { const label = labelOf(input(name)); return label.parentNode.childNodes[label.parentNode.childNodes.indexOf(label) + steps]; };
  const regions = (role: 'status' | 'alert') => box.all().filter((n: any) => n.attributes.role === role);
  const press = async (name: string, on: boolean) => {
    const el = await until(() => { const i = input(name); return i && !props(i).disabled && props(i).checked === !on ? i : undefined; });
    await act(async () => props(el).onChange({ target: { checked: on } }));
  };
  return { box, until, input, after, regions, press };
}

test('a switch pressed far down the list says "switched on" right under itself', async (t) => {
  const s = await screen(t);
  await s.until(() => s.input('Open on your phone'));
  // Before anything is pressed, every switch already has an empty live region, so the words can be announced when they appear.
  assert.ok(s.regions('status').length >= 20, 'each switch has its own status region');
  assert.ok(s.regions('status').every((n: any) => n.textContent === ''));

  await s.press('Open on your phone', true);
  const said = await s.until(() => s.regions('status').find((n: any) => n.textContent === 'Open on your phone switched on.'));
  assert.equal(s.regions('status').filter((n: any) => n.textContent !== '').length, 1, 'only the pressed switch speaks');
  // The words sit directly after the pressed switch's label, not at the end of the whole list.
  assert.equal(s.after('Open on your phone', 1), said, 'message follows the switch');
  // Another switch has an empty region after it, not these words.
  assert.equal(s.after('Chat', 1).textContent, '');
  // It is ordinary text that wraps at 360 px, lined up under the switch text rather than sticking out.
  assert.match(said.attributes.class, /break-words/);
  assert.doesNotMatch(said.attributes.class, /fixed|absolute|whitespace-nowrap/);
});

test('pressing a second switch moves the message to that switch', async (t) => {
  const s = await screen(t);
  await s.press('Chat', true);
  await s.until(() => s.regions('status').find((n: any) => n.textContent === 'Chat switched on.'));
  await s.press('Print your plan', true);
  await s.until(() => s.regions('status').find((n: any) => n.textContent === 'Print your plan switched on.'));
  assert.equal(s.regions('status').filter((n: any) => n.textContent !== '').length, 1);
  assert.equal(s.after('Chat', 1).textContent, '');
  await s.press('Print your plan', false);
  await s.until(() => s.regions('status').find((n: any) => n.textContent === 'Print your plan switched off.'));
});

test('the Build order message keeps its extra sentence, under that switch', async (t) => {
  const s = await screen(t);
  await s.press('Build order', true);
  const said = await s.until(() => s.regions('status').find((n: any) => n.textContent.startsWith('Build order switched on.')));
  assert.match(said.textContent, /Move features on the Progress page, in Next\./);
  assert.equal(s.after('Build order', 1), said);
});

test('a switch that cannot be saved says so under itself, as an alert', async (t) => {
  const s = await screen(t, true);
  await s.press('Paste a list', true);
  const alert = await s.until(() => s.regions('alert').find((n: any) => n.textContent.startsWith('Could not save the change.')));
  assert.equal(s.after('Paste a list', 2), alert, 'the alert follows the switch (its status region is empty)');
  assert.equal(s.regions('alert').length, 1, 'no empty alerts on the page');
  assert.equal(s.regions('status').filter((n: any) => n.textContent !== '').length, 0);
});
