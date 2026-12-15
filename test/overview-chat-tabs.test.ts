// The Overview's chat: one tab for each project, a count on a tab with news, the open project's questions with their
// one-tap answers, and the same answering as the project's own Chat. Over a real planner, drawn into a stand-in page.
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
import { saveExperimentalSettings } from '../server/experimental.ts';
import { chatFeed } from '../server/chat.ts';
import { FakeNode } from './fake-page.ts';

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

const { Overview } = await import('../web/src/overview.tsx');
const { OverviewChat, readCounts, firstTab } = await import('../web/src/overview-chat.tsx');
const { ToastHost, dismiss, toast } = await import('../web/src/toast.tsx');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const ask = (store: Store, pid: string, name: string) => store.create({ kind: 'decision', project_id: pid, data: { name, question: `${name} Pick one.`, options: 'Wood\nIron' } }).id;

/** The Overview's chat over a real planner with two projects, Garden and Harbour. `fill` puts questions and messages in. */
async function overviewChat(t: TestContext, fill: (store: Store, garden: string, harbour: string) => void = () => {}, exp: Record<string, boolean> = {}, whole = false, shown: boolean | 'failed' = true) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  saveExperimentalSettings(store.db, { chat: true, ...exp });
  const garden = store.create({ kind: 'project', data: { name: 'Garden' } });
  const harbour = store.create({ kind: 'project', data: { name: 'Harbour' } });
  fill(store, garden.id, harbour.id);
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${url}`);
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;
  page.addEventListener = () => {};
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => {
    await act(async () => { const last = toast('end'); for (let id = 1; id <= last; id++) dismiss(id); });
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  });
  const context = { expState: shown === 'failed' ? 'failed' : { chat: shown, quick_answers: false } };
  const screen = whole ? createElement(Overview) : createElement(OverviewChat, { projects: [garden, harbour] });
  const routes = [{ element: createElement(Outlet, { context }), children: [{ path: '/', element: createElement('div', null, screen, createElement(ToastHost)) }] }];
  await act(async () => root.render(createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: ['/'] }) })));
  const until = async (done: () => unknown) => {
    for (let i = 0; i < 300; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const tabs = () => box.all().filter((n) => n.attributes.role === 'tab');
  const tab = (name: string) => tabs().find((n) => n.textContent.startsWith(name))!;
  const button = (label: string) => box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  const press = async (label: string) => { const b = button(label); assert.ok(b, `no ${label} button in: ${box.textContent}`); await act(async () => { props(b).onClick(); }); };
  const open = async (name: string) => { await act(async () => { props(tab(name)).onClick(); }); };
  const find = (name: string) => box.all().find((n) => n.nodeName === name)!;
  const type = async (text: string) => { await act(async () => { const area = find('TEXTAREA'); area.value = text; props(area).onChange({ target: area }); }); };
  if (!whole) await until(() => tabs().length === 2);
  return { box, store, garden: garden.id, harbour: harbour.id, asked, until, tabs, tab, button, press, open, find, type, props };
}

test('overview chat: one tab for each project, in a tab list, with the first project open', async (t) => {
  const s = await overviewChat(t);
  assert.deepEqual(s.tabs().map((n) => n.textContent), ['Garden', 'Harbour']);
  assert.equal(s.tabs()[0].parentNode!.attributes.role, 'tablist');
  assert.equal(s.tab('Garden').attributes['aria-selected'], 'true');
  assert.equal(s.tab('Harbour').attributes['aria-selected'], 'false');
  await s.until(() => s.box.all().some((n) => n.attributes.role === 'tabpanel') && s.find('FORM'));
  assert.match(s.box.textContent, /Nothing here yet/);
});

test('overview chat: a tab with questions or new messages shows a count, one without shows none', async (t) => {
  const s = await overviewChat(t, (store, garden, harbour) => {
    ask(store, harbour, 'Which gate?'); ask(store, harbour, 'Which path?');
    store.addComment(harbour, 'I started the gate', 'Claude Code');
  });
  // The project with news opens first, and what it holds is on screen.
  await s.until(() => s.tab('Harbour').attributes['aria-selected'] === 'true');
  assert.equal(s.tab('Garden').textContent, 'Garden');
  await s.until(() => /Harbour.*2/.test(s.tab('Harbour').textContent));
  assert.match(s.tab('Harbour').textContent, /2, 2 to look at/);
});

test('overview chat: another project\'s count is questions waiting plus new messages, and clears when it is opened', async (t) => {
  const s = await overviewChat(t, (store, garden, harbour) => {
    ask(store, garden, 'Which gate?');
    store.addComment(harbour, 'Hello', 'Claude Code');
    store.addComment(harbour, 'Again', 'Claude Code');
  });
  assert.equal(chatFeed(s.store, s.harbour).unread, 2);
  // Garden has a question waiting, so it opens first; Harbour's two new messages are still unread.
  await s.until(() => /Harbour2, 2 to look at/.test(s.tab('Harbour').textContent));
  assert.equal(chatFeed(s.store, s.harbour).unread, 2);
  await s.open('Harbour');
  await s.until(() => s.box.textContent.includes('Again'));
  await s.until(() => chatFeed(s.store, s.harbour).unread === 0);
  assert.equal(s.tab('Harbour').textContent, 'Harbour');
  assert.match(s.tab('Garden').textContent, /Garden1, 1 to look at/);
});

test('overview chat: a question shows one tap options and a tap answers it, as in the project\'s Chat', async (t) => {
  let id = '';
  const s = await overviewChat(t, (store, garden) => { id = ask(store, garden, 'Which gate?'); });
  await s.until(() => s.button('Iron'));
  const buttons = s.box.all().filter((n) => n.nodeName === 'BUTTON' && ['Wood', 'Iron'].includes(n.textContent));
  assert.equal(buttons.length, 2);
  for (const b of buttons) assert.match(String(props(b).className), /min-h-11/);
  await s.press('Iron');
  await s.until(() => s.box.textContent.includes('You chose: Iron'));
  assert.equal(s.store.get(id).data.chosen, 'Iron');
  assert.deepEqual(s.store.comments(id).map((c) => c.body), ['Chose: Iron']);
  assert.ok(s.asked.some((a) => a === `POST /api/entities/${id}/answer`), 'the answer did not go through the same call as Chat');
  await s.until(() => s.tab('Garden').textContent === 'Garden');
});

test('overview chat: with read and done marks on, a message sent here is marked like one sent in Chat', async (t) => {
  const s = await overviewChat(t, () => {}, { chat_receipts: true });
  await s.until(() => s.find('TEXTAREA'));
  assert.match(s.box.textContent, /Claude Code has not read this chat since you turned on read marks/);
  await s.type('Please start with the gate');
  await act(async () => { props(s.find('FORM')).onSubmit({ preventDefault() {} }); });
  await s.until(() => s.box.textContent.includes('Please start with the gate') && s.find('TEXTAREA').value === '');
  assert.match(s.box.textContent, /Sent/);
  assert.deepEqual(s.store.comments(s.garden).map((c) => c.body), ['Please start with the gate']);
});

test('overview chat: a message goes to the project of the open tab', async (t) => {
  const s = await overviewChat(t);
  await s.open('Harbour');
  await s.until(() => s.find('TEXTAREA'));
  await s.type('Is the dock ready?');
  await act(async () => { props(s.find('FORM')).onSubmit({ preventDefault() {} }); });
  await s.until(() => s.store.comments(s.harbour).length === 1);
  assert.equal(s.store.comments(s.garden).length, 0);
});

test('overview chat: the arrow keys, Home and End move between tabs, and only the open tab is a Tab stop', async (t) => {
  const s = await overviewChat(t);
  assert.equal(s.tab('Garden').attributes.tabindex, '0');
  assert.equal(s.tab('Harbour').attributes.tabindex, '-1');
  const key = async (from: string, k: string) => act(async () => { props(s.tab(from)).onKeyDown({ key: k, preventDefault() {} }); });
  await key('Garden', 'ArrowRight');
  assert.equal(s.tab('Harbour').attributes['aria-selected'], 'true');
  await key('Harbour', 'ArrowRight'); // wraps round
  assert.equal(s.tab('Garden').attributes['aria-selected'], 'true');
  await key('Garden', 'End');
  assert.equal(s.tab('Harbour').attributes['aria-selected'], 'true');
  await key('Harbour', 'Home');
  assert.equal(s.tab('Garden').attributes['aria-selected'], 'true');
  await key('Garden', 'ArrowLeft');
  assert.equal(s.tab('Harbour').attributes['aria-selected'], 'true');
});

test('overview chat: tabs and buttons are finger-sized and a long list of tabs scrolls sideways', async (t) => {
  const s = await overviewChat(t);
  for (const n of s.tabs()) assert.match(String(props(n).className), /min-h-11/);
  assert.match(String(props(s.tabs()[0].parentNode).className), /overflow-x-auto/);
  await s.until(() => s.button('Send'));
  assert.match(String(props(s.button('Send')).className), /min-h-11/);
});

test('overview chat: text typed for one project stays when you look at another tab and come back', async (t) => {
  const s = await overviewChat(t);
  await s.until(() => s.find('TEXTAREA'));
  await s.type('Draft for the garden');
  await s.open('Harbour');
  await s.until(() => s.find('TEXTAREA') && s.find('TEXTAREA').value === '');
  await s.open('Garden');
  await s.until(() => s.find('TEXTAREA').value === 'Draft for the garden');
  assert.equal(s.store.comments(s.garden).length, 0);
});

test('overview chat: a project whose chat cannot be read has no number, and the first tab to open is the first with news', async () => {
  const counts = await readCounts(['a', 'b', 'c'], async (id) => { if (id === 'b') throw new Error('down'); return id === 'c' ? { waiting: 1, unread: 2 } : { waiting: 0, unread: 0 }; });
  assert.deepEqual(counts, { c: 3 });
  assert.equal(firstTab(['a', 'b', 'c'], counts), 'c');
  assert.equal(firstTab(['a', 'b'], {}), 'a');
  assert.equal(firstTab([], {}), undefined);
});

test('overview chat: it is wired in behind the Chat setting and loads apart from the first screen', () => {
  const overview = readFileSync(new URL('../web/src/overview.tsx', import.meta.url), 'utf8');
  assert.match(overview, /lazyPage\(\(\) => import\('\.\/overview-chat\.tsx'\), 'OverviewChat'/);
  assert.match(overview, /ctx\.expState\.chat === true/);
  assert.match(overview, /\{oneChat && <OverviewChat /);
  const chat = readFileSync(new URL('../web/src/chat.tsx', import.meta.url), 'utf8');
  assert.match(chat, /export function useChat/);
  assert.match(chat, /const c = useChat\(pid\)/); // the project's Chat reads and answers through the same code
});

test('overview: with Chat on the Overview shows the chat above the projects; with it off it shows none and asks for none', async (t) => {
  const on = await overviewChat(t, (store, garden) => { ask(store, garden, 'Which gate?'); }, {}, true, true);
  await on.until(() => on.tabs().length === 2 && on.button('Iron'));
  assert.match(on.box.textContent, /Chat with Claude Code/);
  assert.ok(on.asked.some((a) => a.includes('/chat')));
});

test('overview: with Chat off, or its setting not read yet or not readable, the Overview has no chat and asks for none', async (t) => {
  for (const shown of [false, 'failed'] as const) {
    const off = await overviewChat(t, (store, garden) => { ask(store, garden, 'Which gate?'); }, { chat: false }, true, shown);
    await off.until(() => off.box.textContent.includes('Garden'));
    await wait();
    assert.doesNotMatch(off.box.textContent, /Chat with Claude Code/);
    assert.equal(off.tabs().length, 0);
    assert.deepEqual(off.asked.filter((a) => a.includes('/chat')), []);
  }
});
