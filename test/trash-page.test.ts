// The Trash page on screen: what it lists, Restore, and the two buttons that delete for good.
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

// The page scrolls its error message into view, and the delete question asks what is inside it.
Object.assign(FakeNode.prototype, {
  scrollIntoView() {},
  contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); },
});
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const buttons = (n: FakeNode, label: string) => n.all().filter((b) => b.nodeName === 'BUTTON' && b.textContent === label);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

/** Draws the Trash page over a real planner holding what `fill` put in it. */
async function trashPage(t: { after(f: () => unknown): void }, fill: (store: Store) => void) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  fill(store);
  /** Every request that would change something. */
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') sent.push(`${init.method} ${url}`);
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(TrashPage)));

  const until = async (done: () => unknown) => {
    for (let i = 0; i < 200; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  /** The part of the page about one deleted thing: all that surrounds its Restore button and no other. */
  const row = (title: string) => buttons(box, 'Restore').map((b) => {
    let n = b;
    while (n.parentNode && buttons(n.parentNode, 'Restore').length === 1) n = n.parentNode;
    return n;
  }).find((n) => n.textContent.includes(title));
  const dialog = () => box.all().find((n) => n.attributes.role === 'dialog');
  const press = async (inside: FakeNode, label: string) => {
    const [button] = buttons(inside, label);
    assert.ok(button, `no ${label} button in: ${inside.textContent}`);
    await act(async () => { await props(button).onClick(); });
  };
  const inTrash = () => store.trash().map((r) => r.title as string).sort();
  return { box, store, sent, until, row, dialog, press, inTrash };
}

const project = (store: Store) => store.create({ kind: 'project', data: { name: 'Shop' } });
const feature = (store: Store, project_id: string, name: string) => store.create({ kind: 'feature', project_id, data: { name } });
/** Two deleted features in a project that is still there. */
const twoDeleted = (store: Store) => {
  const p = project(store);
  for (const name of ['Gift cards', 'Wish list']) store.remove(feature(store, p.id, name).id, false);
};

test('a deleted record is listed with its name, who deleted it and the reason', async (t) => {
  const p = await trashPage(t, (store) => {
    store.remove(feature(store, project(store).id, 'Gift cards').id, false, 'Claude Code', 'Added twice by mistake');
  });
  await p.until(() => p.row('Gift cards'));
  const text = p.row('Gift cards')!.textContent;
  assert.match(text, /Deleted by Claude Code/);
  assert.match(text, /Added twice by mistake/);
});

test('Restore brings the record back and takes it off the screen', async (t) => {
  let id = '';
  const p = await trashPage(t, (store) => {
    id = feature(store, project(store).id, 'Gift cards').id;
    store.remove(id, false);
  });
  await p.until(() => p.row('Gift cards'));
  await p.press(p.row('Gift cards')!, 'Restore');
  await p.until(() => p.box.textContent.includes('The trash is empty.'));
  assert.doesNotMatch(p.box.textContent, /Gift cards/);
  assert.equal(p.store.get(id).title, 'Gift cards');
  assert.deepEqual(p.inTrash(), []);
});

test('a refused restore says why and keeps the row', async (t) => {
  let id = '';
  const p = await trashPage(t, (store) => {
    const shop = project(store);
    id = feature(store, shop.id, 'Gift cards').id;
    store.remove(id, false);
    store.remove(shop.id, false);
  });
  await p.until(() => p.row('Gift cards'));
  await p.press(p.row('Gift cards')!, 'Restore');
  await p.until(() => p.box.all().some((n) => n.attributes.role === 'alert' && n.textContent === 'Its project was deleted too. Restore the project first.'));
  assert.ok(p.row('Gift cards'));
  assert.deepEqual(p.inTrash(), ['Gift cards', 'Shop']);
  assert.throws(() => p.store.get(id));
});

test('Delete for good asks first, then deletes only that entry', async (t) => {
  const p = await trashPage(t, twoDeleted);
  await p.until(() => p.row('Gift cards'));

  await p.press(p.row('Gift cards')!, 'Delete for good');
  assert.match(p.dialog()!.textContent, /Gift cards.*cannot be restored/);
  await p.press(p.dialog()!, 'Cancel');
  assert.ok(!p.dialog());
  assert.deepEqual(p.sent, []);

  await p.press(p.row('Gift cards')!, 'Delete for good');
  await wait();
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.inTrash(), ['Gift cards', 'Wish list']);

  await p.press(p.dialog()!, 'Delete for good');
  await p.until(() => !p.row('Gift cards'));
  assert.ok(p.row('Wish list'));
  assert.deepEqual(p.inTrash(), ['Wish list']);
});

test('Empty trash asks first, then deletes everything in it', async (t) => {
  const p = await trashPage(t, twoDeleted);
  await p.until(() => p.row('Gift cards'));

  await p.press(p.box, 'Empty trash');
  assert.match(p.dialog()!.textContent, /Empty the trash\?/);
  await p.press(p.dialog()!, 'Cancel');
  assert.ok(!p.dialog());
  assert.deepEqual(p.sent, []);

  await p.press(p.box, 'Empty trash');
  await wait();
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.inTrash(), ['Gift cards', 'Wish list']);

  await p.press(p.dialog()!, 'Empty trash');
  await p.until(() => p.box.textContent.includes('The trash is empty.'));
  assert.deepEqual(p.inTrash(), []);
});
