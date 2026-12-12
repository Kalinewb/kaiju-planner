// The Trash page's Restore button: one press sends one request, success says what came back, failure shows an alert and lets you try again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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
const { TrashPage } = await import('../web/src/pages-misc.tsx');
const { ToastHost } = await import('../web/src/toast.tsx');

Object.assign(FakeNode.prototype, {
  scrollIntoView() {},
  contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); },
});
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

/** The Trash page and the message corner over a real planner. A restore request waits until `release()` when `hold` is set. */
async function trashPage(t: { after(f: () => unknown): void }, fill: (store: Store) => void, hold = false) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  fill(store);
  const restores: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'POST' && String(url).endsWith('/restore')) { restores.push(String(url)); if (hold) await gate; }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = doc.createElement('div');
  const corner: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  const cornerRoot = createRoot(corner as unknown as Element);
  // Messages live outside the page, so close what this test left for the next one.
  t.after(async () => {
    await act(async () => { for (const n of corner.all()) if (n.attributes['aria-label'] === 'Dismiss') props(n).onClick(); });
    await act(async () => { root.unmount(); cornerRoot.unmount(); });
    globalThis.fetch = realFetch;
  });
  await act(async () => { root.render(createElement(TrashPage)); cornerRoot.render(createElement(ToastHost)); });
  const until = async (done: () => unknown) => {
    for (let i = 0; i < 200; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent} | ${corner.textContent}`);
  };
  /** The Restore button of the row that holds `title`: the one whose row has no other Restore button. */
  const button = (title: string) => box.all().find((b) => {
    if (b.nodeName !== 'BUTTON' || !/^Restor/.test(b.textContent)) return false;
    let n = b;
    while (n.parentNode && n.parentNode.all().filter((x) => x.nodeName === 'BUTTON' && /^Restor/.test(x.textContent)).length === 1) n = n.parentNode;
    return n.textContent.includes(title);
  })!;
  return { box, corner, store, restores, release, until, button };
}

const feature = (store: Store, name: string, deleteProject = false) => {
  const shop = store.create({ kind: 'project', data: { name: 'Shop' } });
  const f = store.create({ kind: 'feature', project_id: shop.id, data: { name } });
  store.remove(f.id, false);
  if (deleteProject) store.remove(shop.id, false);
  return f.id;
};

test('two quick presses send one request, and the pressed button is greyed out meanwhile', async (t) => {
  const p = await trashPage(t, (s) => { feature(s, 'Gift cards'); }, true);
  await p.until(() => p.button('Gift cards'));
  const b = p.button('Gift cards');
  await act(async () => { props(b).onClick(); props(b).onClick(); });
  assert.ok('disabled' in p.button('Gift cards').attributes, 'the button is greyed out');
  assert.equal(p.button('Gift cards').textContent, 'Restoring…');
  p.release();
  await p.until(() => p.box.textContent.includes('The trash is empty.'));
  assert.equal(p.restores.length, 1);
  assert.deepEqual(p.store.trash(), []);
  assert.doesNotMatch(p.box.textContent, /already restored/);
  assert.equal(p.box.all().filter((n) => n.attributes.role === 'alert').length, 0);
});

test('a restore says which item came back', async (t) => {
  const p = await trashPage(t, (s) => { feature(s, 'Gift cards'); });
  await p.until(() => p.button('Gift cards'));
  await act(async () => { await props(p.button('Gift cards')).onClick(); });
  await p.until(() => p.corner.textContent.includes('Restored "Gift cards".'));
  const message = p.corner.all().find((n) => n.attributes.role === 'status');
  assert.ok(message, 'the confirmation is a status message');
});

test('a failed restore shows an alert and the button works again', async (t) => {
  const p = await trashPage(t, (s) => { feature(s, 'Gift cards', true); });
  await p.until(() => p.button('Gift cards'));
  await act(async () => { await props(p.button('Gift cards')).onClick(); });
  await p.until(() => p.box.all().some((n) => n.attributes.role === 'alert' && n.textContent === 'Its project was deleted too. Restore the project first.'));
  assert.equal(p.button('Gift cards').textContent, 'Restore');
  assert.ok(!('disabled' in p.button('Gift cards').attributes), 'the button is enabled again');
  assert.doesNotMatch(p.corner.textContent, /Restored/);
  // Pressing again sends a second request: the failure did not lock the button.
  await act(async () => { await props(p.button('Gift cards')).onClick(); });
  assert.equal(p.restores.length, 2);
});
