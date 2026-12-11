// Structure tree rows: an old or missing "checked" date explains itself in words on the row, not only on hover.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
// The window keeps the listeners the menu adds, so a test can press a key or click somewhere else.
const listening = new Map<string, Set<(e: any) => void>>();
const win = {
  document: page, HTMLIFrameElement: class {},
  addEventListener(type: string, fn: (e: any) => void) { (listening.get(type) ?? listening.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener(type: string, fn: (e: any) => void) { listening.get(type)?.delete(fn); },
};
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const { Structure } = await import('../web/src/structure.tsx');

const WARNING = 'version and install info may be out of date';
const daysAgo = (n: number) => { const d = new Date(Date.now() - n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** A real, logged-in server holding the given components, and the Structure page. Returns each component's row. */
async function show(t: TestContext, parts: Record<string, Record<string, string>>) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  for (const [name, data] of Object.entries(parts)) store.create({ kind: 'part', project_id: project.id, data: { name, ...data } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project } }), children: [{ path: '/', element: createElement(Structure) }] }]);
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await act(async () => { await new Promise((done) => setTimeout(done, 200)); });

  return (name: string) => {
    const row = box.all().find((n) => n.nodeName === 'DIV' && n.attributes.class?.includes('border-b') && n.all().some((a) => a.nodeName === 'A' && a.textContent === name));
    assert.ok(row, `no row for ${name}: ${box.textContent}`);
    return row;
  };
}
const warning = (row: FakeNode) => row.all().find((n) => n.nodeName === 'SPAN' && n.textContent.includes(WARNING));

test('an old or never checked row says in visible words that its information may be out of date', async (t) => {
  const row = await show(t, {
    Old: { version: '1.2.0', facts_verified_on: daysAgo(45) },
    Never: { install_state: 'Installed' },
  });
  for (const [name, age] of [['Old', /^checked 4[456] days ago: /], ['Never', /^never checked: /]] as const) {
    const text = warning(row(name))!;
    assert.ok(text, `${name}: ${row(name).textContent}`);
    assert.match(text.textContent, age);
    assert.equal(text.attributes.title, undefined, 'nothing is left to hover for');
    assert.equal(text.attributes['aria-hidden'], undefined);
    // At 360 px: a short line that wraps inside the wrapping row, never clipped, hidden or held on one line.
    assert.ok(text.textContent.length <= 80, text.textContent);
    assert.doesNotMatch(text.attributes.class, /nowrap|truncate|hidden|sr-only|shrink-0|line-clamp/);
    assert.ok(row(name).attributes.class.includes('flex-wrap'));
  }
});

test('a recently checked row, and one with no version or install state, show no warning', async (t) => {
  const row = await show(t, {
    Fresh: { version: '2.0', facts_verified_on: daysAgo(3) },
    Plain: { facts_verified_on: daysAgo(400) },
  });
  for (const name of ['Fresh', 'Plain']) assert.equal(warning(row(name)), undefined, row(name).textContent);
});
