// The Chat page on screen, over a real planner: sending, what a failed send says, answering, and older messages.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { chatFeed } from '../server/chat.ts';
import { markChatMessage } from '../server/chat.ts';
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
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const { ChatPage, NOT_SENT } = await import('../web/src/chat.tsx');
const { ToastHost, dismiss, toast } = await import('../web/src/toast.tsx');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });

/** The Chat page over a real planner holding what `fill` put in one project. */
async function chatScreen(t: TestContext, fill: (store: Store, pid: string) => void = () => {}) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  saveExperimentalSettings(store.db, { chat: true });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  fill(store, project.id);

  /** `down` stands for no connection: no request gets through. */
  const net = { down: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (net.down) throw new TypeError('fetch failed');
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  // The page reads again when it becomes visible; keep the listener so a test can do that.
  const shown: (() => void)[] = [];
  page.addEventListener = (type: string, f: () => void) => { if (type === 'visibilitychange') shown.push(f); };

  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => {
    // Error messages stay until closed, and the list is shared by every test.
    await act(async () => { const last = toast('end'); for (let id = 1; id <= last; id++) dismiss(id); });
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  });
  const context = { project, reload() {}, error: null, expState: { chat: true, four_places: false } };
  const routes = [{ element: createElement(Outlet, { context }), children: [{ path: '/p/:pid/chat', element: createElement(Fragment, null, createElement(ChatPage), createElement(ToastHost)) }] }];
  await act(async () => root.render(createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: [`/p/${project.id}/chat`] }) })));

  const until = async (done: () => unknown) => {
    for (let i = 0; i < 300; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const find = (name: string) => box.all().find((n) => n.nodeName === name)!;
  const button = (label: string) => box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  const press = async (label: string) => {
    const b = button(label);
    assert.ok(b, `no ${label} button in: ${box.textContent}`);
    await act(async () => { props(b).onClick(); });
  };
  const typed = () => props(find('TEXTAREA')).value as string;
  const send = async (text: string) => {
    await act(async () => { const area = find('TEXTAREA'); area.value = text; props(area).onChange({ target: area }); });
    await act(async () => { props(find('FORM')).onSubmit({ preventDefault() {} }); });
  };
  /** What is announced as wrong: under the box, and in the messages at the corner. */
  const underBox = () => find('FORM').all().find((n) => n.attributes.role === 'alert')?.textContent;
  const toasts = () => box.all().filter((n) => n.attributes.role === 'alert' && !find('FORM').all().includes(n)).map((n) => n.textContent.replace(/×$/, ''));
  await until(() => find('FORM'));
  return { box, store, pid: project.id, net, shown, until, find, button, press, typed, send, underBox, toasts };
}

test('chat screen: a sent message appears and the box clears', async (t) => {
  const s = await chatScreen(t);
  await s.send('Please start with the gate');
  await s.until(() => s.box.textContent.includes('Please start with the gate') && s.typed() === '');
  assert.equal(s.find('TEXTAREA').value, '');
  assert.equal(s.underBox(), undefined);
  assert.deepEqual(s.store.comments(s.pid).map((c) => c.body), ['Please start with the gate']);
});

test('chat screen: a refused message keeps the text and says why', async (t) => {
  const s = await chatScreen(t);
  const long = 'a'.repeat(4001);
  await s.send(long);
  await s.until(() => s.underBox());
  const why = 'Not sent. Comments can be at most 4000 characters. Shorten it, or split it into two comments.';
  assert.equal(s.underBox(), why);
  assert.deepEqual(s.toasts(), [why]);
  assert.equal(s.typed(), long);
  assert.equal(s.store.comments(s.pid).length, 0);
});

test('chat screen: with no connection it says so and the text stays', async (t) => {
  const s = await chatScreen(t);
  s.net.down = true;
  await s.send('Are you there?');
  await s.until(() => s.underBox());
  assert.equal(s.underBox(), NOT_SENT);
  assert.deepEqual(s.toasts(), [NOT_SENT]);
  assert.equal(s.typed(), 'Are you there?');
});

test('chat screen: when the planner fails, it is not shown as a refusal', async (t) => {
  const s = await chatScreen(t);
  const planner = globalThis.fetch;
  globalThis.fetch = (async () => new Response('<h1>Bad gateway</h1>', { status: 502 })) as typeof fetch;
  await s.send('Are you there?');
  await s.until(() => s.underBox());
  globalThis.fetch = planner;
  assert.equal(s.underBox(), NOT_SENT);
  assert.equal(s.typed(), 'Are you there?');
});

test('chat screen: opening the page marks the chat as seen', async (t) => {
  const s = await chatScreen(t, (store, pid) => { store.addComment(pid, 'I have a plan', 'Claude Code'); });
  await s.until(() => chatFeed(s.store, s.pid).unread === 0);
  assert.match(s.box.textContent, /I have a plan/);
});

test('chat screen: an empty chat says what will show up', async (t) => {
  const s = await chatScreen(t);
  assert.match(s.box.textContent, /Nothing here yet\. When Claude Code has a question, it shows up here\. You can also write to it below\./);
});

test('chat screen: answering a waiting question saves it and the card says what you chose', async (t) => {
  let id = '';
  const s = await chatScreen(t, (store, pid) => {
    id = store.create({ kind: 'decision', project_id: pid, data: { name: 'Which gate?', question: 'Pick one.', options: 'Wood\nIron' } }).id;
  });
  await s.press('Iron');
  await s.until(() => s.box.textContent.includes('You chose: Iron'));
  assert.equal(s.store.get(id).data.chosen, 'Iron');
  assert.deepEqual(s.store.comments(id).map((c) => c.body), ['Chose: Iron']);
});

test('chat screen: Show earlier messages adds the older ones', async (t) => {
  const s = await chatScreen(t, (store, pid) => {
    for (let i = 1; i <= 52; i++) {
      const c = store.addComment(pid, `Message number ${i}.`, 'You');
      // A time of its own for each, as messages sharing a time are kept on one page.
      store.db.prepare('UPDATE comments SET at = ? WHERE id = ?').run(new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), c.id);
    }
  });
  assert.ok(!s.box.textContent.includes('Message number 1.'));
  assert.match(s.box.textContent, /Message number 52\./);
  await s.press('Show earlier messages');
  await s.until(() => s.box.textContent.includes('Message number 1.'));
  assert.match(s.box.textContent, /Message number 2\./);
  assert.match(s.box.textContent, /Message number 52\./);
  assert.equal(s.button('Show earlier messages'), undefined);
});

test('chat screen: a failed reload keeps the messages and says so', async (t) => {
  const s = await chatScreen(t, (store, pid) => { store.addComment(pid, 'Keep me on screen', 'You'); });
  s.net.down = true;
  await act(async () => { for (const f of s.shown) f(); });
  await s.until(() => s.box.textContent.includes('The latest messages could not be read.'));
  assert.match(s.box.textContent, /Keep me on screen/);
});

test('chat screen: with read and done marks on, the next reading moves a message from Sent to Done', async (t) => {
  let id = '';
  const s = await chatScreen(t, (store, pid) => {
    saveExperimentalSettings(store.db, { chat_receipts: true });
    id = store.addComment(pid, 'Please fix the gate', 'You').id;
  });
  assert.match(s.box.textContent, /Claude Code has not read this chat since you turned on read marks/);
  assert.match(s.box.textContent, /Sent/);

  chatFeed(s.store, s.pid, undefined, { agent: true });
  markChatMessage(s.store, id, { state: 'done', note: 'The gate shuts now.' });
  await act(async () => { for (const f of s.shown) f(); });
  await s.until(() => s.box.textContent.includes('Claude Code says: The gate shuts now.'));
  assert.match(s.box.textContent, /Claude Code last read this chat just now/);
  assert.match(s.box.textContent, /Done · /);
});

test('chat screen: with read and done marks off, there is no line under a message or the title', async (t) => {
  const s = await chatScreen(t, (store, pid) => { store.addComment(pid, 'Please fix the gate', 'You'); });
  assert.doesNotMatch(s.box.textContent, /Sent|read this chat/);
});

test('chat screen: your own question is yours, and one written with a token is from Claude Code', async (t) => {
  const s = await chatScreen(t, (store, pid) => {
    const mine = store.create({ kind: 'decision', project_id: pid, data: { name: 'My gate?', options: 'Wood\nIron', chosen: 'Wood' } });
    store.db.prepare("UPDATE entities SET status = 'Proposed' WHERE id = ?").run(mine.id);
    store.create({ kind: 'decision', project_id: pid, data: { name: 'Their path?', options: 'Stone\nGravel' }, prov: { name: 'ai', options: 'ai' }, actor: 'Claude Code' });
  });
  assert.match(s.box.textContent, /Your questionMy gate\?Your suggestion: Wood/);
  assert.match(s.box.textContent, /Question from Claude CodeTheir path\?/);
});
