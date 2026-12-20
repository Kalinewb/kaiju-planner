// Settings opened at #experimental scrolls to the Experimental heading and puts the keyboard on it.
import { test } from 'node:test';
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

// The fake page does not scroll or focus; these record which element was asked to.
const scrolled: Array<{ node: any; options: unknown }> = []; const focused: any[] = [];
(FakeNode.prototype as any).scrollIntoView = function (options: unknown) { scrolled.push({ node: this, options }); };
FakeNode.prototype.focus = function () { focused.push(this); };

async function open(t: { after(f: () => unknown): void }, address: string) {
  scrolled.length = 0; focused.length = 0;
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
  const router = createMemoryRouter([{ path: '/settings', element: createElement(SettingsPage) }], { initialEntries: [address] });
  const box: any = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  // Let the cards finish loading, so a late redraw cannot hide a wrong focus.
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const heading = box.all().find((n: any) => n.nodeName === 'H2' && n.attributes.id === 'experimental');
  assert.ok(heading, `no Experimental heading: ${box.textContent}`);
  return heading;
}

test('Settings at #experimental scrolls to the Experimental heading and focuses it', async (t) => {
  const heading = await open(t, '/settings#experimental');
  assert.ok(scrolled.some((s) => s.node === heading && (s.options as any)?.block === 'start'), 'heading was not scrolled to');
  assert.equal(focused.at(-1), heading, 'heading does not have the keyboard');
  assert.ok(scrolled.every((s) => s.node === heading), 'something else was scrolled to');
  assert.ok(focused.every((n) => n === heading), 'something else took focus');
});

test('Settings with no address hash, or another one, neither scrolls nor moves focus', async (t) => {
  for (const address of ['/settings', '/settings#other']) {
    await open(t, address);
    assert.equal(scrolled.length, 0, `${address} scrolled`);
    assert.equal(focused.length, 0, `${address} moved focus`);
  }
});

test('The Experimental heading can take focus from a script but is not in the tab order', async (t) => {
  const heading = await open(t, '/settings');
  assert.equal(heading.attributes.tabindex, '-1');
});
