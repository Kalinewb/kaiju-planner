// The Planning Assistant shows each message once, although the saved history is read again after every send.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {} });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const assistantFile: string = '../web/src/assistant.tsx';
const { Assistant } = await import(assistantFile);

const PASSWORD = 'correct horse battery';

/**
 * Draws the assistant against the real planner, with a stand-in for Claude that answers "Reply 1", "Reply 2", …
 * `claude.ideas` are proposed with the next answer; `claude.fails` and `server.historyFails` break those requests.
 */
async function screen(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword(PASSWORD);
  const claude = { asked: 0, ideas: [] as string[], fails: false, wait: null as Promise<void> | null };
  const fetchImpl: FetchLike = async () => {
    const n = ++claude.asked;
    await claude.wait;
    const content = [{ type: 'text', text: `Reply ${n}` }, ...claude.ideas.splice(0).map((name) => ({ type: 'tool_use', name: 'propose_feature', input: { name, user_said: 'so' } }))];
    return { ok: !claude.fails, status: claude.fails ? 500 : 200, json: async () => ({ content }) };
  };
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  const server = { historyReads: 0, historyFails: false };
  let cookie = '';
  const request = async (url: string, init: RequestInit = {}) => {
    const res = await app.request(url, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie } });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return res;
  };
  const post = (url: string, body: unknown) => request(url, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/login', { password: PASSWORD });
  await post('/api/ai/settings', { apiKey: 'sk-ant-test-key-abcdefghij1234', enabled: true });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const other = store.create({ kind: 'project', data: { name: 'Kitchen' } });

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/ai/chat/') && (init?.method ?? 'GET') === 'GET') {
      server.historyReads++;
      if (server.historyFails) return new Response('{"error":"Something went wrong."}', { status: 500 });
    }
    return request(url, init);
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  /** Long enough for the reload that follows a change (60 ms after it). */
  const settle = screenSettler(box, { held: () => (claude.wait ? 1 : 0) });
  const show = async (p: typeof project) => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
      createElement(Route, { element: createElement(Outlet, { context: { project: p } }) }, createElement(Route, { path: '*', element: createElement(Assistant) }))))));
    await settle();
  };
  await show(project);

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const buttons = (name: string): any[] => all().filter((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const press = async (name: string, which = 0) => {
    const b = buttons(name)[which];
    assert.ok(b, `no button "${name}" on screen`);
    await act(async () => { props(b).onClick(); });
    await settle();
  };
  const field = () => all().find((n) => n.nodeName === 'TEXTAREA');
  const send = async (text: string) => {
    await act(async () => { props(field()).onChange({ target: { value: text } }); });
    await act(async () => { props(all().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }); });
    await settle();
  };
  /** The words of every message bubble, in order. */
  const bubbles = (): string[] => all().filter((n) => n.nodeName === 'DIV' && /\bwhitespace-pre-wrap rounded-xl\b/.test(n.attributes.class ?? '')).map((n) => n.textContent);
  return {
    claude, server, store, project, other, show, settle, send, press, buttons, bubbles,
    typed: () => props(field()).value as string,
    text: () => box.textContent as string,
  };
}

test('assistant chat: each message shows once after the history is read again, also the same text sent twice', async (t) => {
  const s = await screen(t);
  const reads = s.server.historyReads;
  await s.send('Add a pond');
  assert.ok(s.server.historyReads > reads, 'the history was not read again');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1']);
  await s.send('Add a shed');
  await s.send('Add a shed');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2', 'Add a shed', 'Reply 3']);
});

test('assistant chat: the sent message shows once while Claude is answering', async (t) => {
  const s = await screen(t);
  let answer!: () => void;
  s.claude.wait = new Promise<void>((done) => { answer = done; });
  await s.send('Add a pond');
  assert.deepEqual(s.bubbles(), ['Add a pond']);
  answer();
  await s.settle();
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1']);
});

test('assistant chat: messages from an earlier visit come first, once', async (t) => {
  const s = await screen(t);
  await s.send('Add a pond');
  await s.show(s.other);
  await s.show(s.project);
  await s.send('Add a shed');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2']);
});

test('assistant chat: a proposal stays under its reply, kept stays saved and dismissed stays gone', async (t) => {
  const s = await screen(t);
  s.claude.ideas = ['Bench', 'Fountain'];
  await s.send('Add seats and water');
  assert.deepEqual(s.bubbles(), ['Add seats and water', 'Reply 1']);
  assert.ok(!s.text().includes('[Proposal shown'));
  assert.ok(s.text().indexOf('Reply 1') < s.text().indexOf('Bench'));
  assert.equal(s.buttons('Keep as a draft feature').length, 2);
  assert.equal(s.buttons('Dismiss').length, 2);

  // Keep the second, then dismiss the first: the kept card must not forget that it was saved.
  await s.press('Keep as a draft feature', 1);
  assert.match(s.text(), /Saved as a draft\./);
  await s.press('Dismiss');
  await s.send('Thanks');
  assert.ok(!s.text().includes('Bench'));
  assert.match(s.text(), /Saved as a draft\./);
  assert.equal(s.buttons('Keep as a draft feature').length, 0);
  assert.ok(s.text().indexOf('Reply 1') < s.text().indexOf('Fountain') && s.text().indexOf('Fountain') < s.text().indexOf('Thanks'));
  assert.deepEqual(s.store.list({ project_id: s.project.id, kind: 'feature' }).map((f) => f.title), ['Fountain']);
  assert.deepEqual(s.bubbles(), ['Add seats and water', 'Reply 1', 'Thanks', 'Reply 2']);
});

test('assistant chat: new messages stay on screen when the history cannot be read again', async (t) => {
  const s = await screen(t);
  await s.send('Add a pond');
  s.server.historyFails = true;
  await s.send('Add a shed');
  await s.send('Add a gate');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2', 'Add a gate', 'Reply 3']);
  s.server.historyFails = false;
  await s.send('Add a bed');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2', 'Add a gate', 'Reply 3', 'Add a bed', 'Reply 4']);
});

test('assistant chat: a message that could not be sent goes back into the box', async (t) => {
  const s = await screen(t);
  await s.send('Add a pond');
  s.claude.fails = true;
  await s.send('Add a shed');
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1']);
  assert.equal(s.typed(), 'Add a shed');
  assert.match(s.text(), /Claude could not answer this request\./);
});

for (const historyFails of [false, true]) {
  test(`assistant chat: Clear conversation empties everything${historyFails ? ', also when the history cannot be read again' : ''}`, async (t) => {
    const s = await screen(t);
    s.claude.ideas = ['Bench'];
    await s.send('Add a seat');
    await s.send('Thanks');
    s.server.historyFails = historyFails;
    await s.press('Clear conversation');
    await s.press('Clear');
    assert.deepEqual(s.bubbles(), []);
    assert.ok(!s.text().includes('Bench'));
    assert.equal(s.buttons('Clear conversation').length, 0);
    s.server.historyFails = false;
    await s.send('Again');
    assert.deepEqual(s.bubbles(), ['Again', 'Reply 3']);
  });
}

test('assistant chat: messages and proposals never show under another project', async (t) => {
  const s = await screen(t);
  s.claude.ideas = ['Bench'];
  await s.send('Add a seat');
  // The history of the other project cannot be read, so anything shown there was carried over.
  s.server.historyFails = true;
  await s.show(s.other);
  assert.deepEqual(s.bubbles(), []);
  assert.ok(!s.text().includes('Bench'));
});

test('assistant chat: an answer that arrives after changing project does not show there', async (t) => {
  const s = await screen(t);
  let answer!: () => void;
  s.claude.wait = new Promise<void>((done) => { answer = done; });
  s.claude.ideas = ['Bench'];
  await s.send('Add a seat');
  await s.show(s.other);
  answer();
  await s.settle();
  assert.deepEqual(s.bubbles(), []);
  assert.ok(!s.text().includes('Bench'));
  assert.ok(!s.text().includes('Claude is thinking'));
});
