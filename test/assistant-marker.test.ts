// The saved "[Proposal shown: …]" note reads as a plain sentence when the conversation is opened again.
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
  const claude = { asked: 0, ideas: [] as string[], fails: false, wait: null as Promise<void> | null, sent: [] as { role: string; content: string }[][] };
  const fetchImpl: FetchLike = async (_u, init) => {
    claude.sent.push(JSON.parse(String((init as any).body)).messages);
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
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 150)));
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

const NOTE = (names: string) => `\n\n[Proposal shown: ${names}]`;
const PLAIN = 'Shown here as a draft proposal: ';

test('assistant marker: after leaving and returning, the note reads as a plain sentence with every name', async (t) => {
  const s = await screen(t);
  s.claude.ideas = ['Bench', 'Fountain [big]'];
  await s.send('Add seats and water');
  await s.show(s.other);
  await s.show(s.project);
  assert.ok(!s.text().includes('[Proposal shown'));
  assert.ok(s.text().includes(`${PLAIN}Bench, Fountain [big]. The card is not shown again. If you saved it, you can find it in Features.`));
  assert.equal(s.buttons('Keep as a draft feature').length, 0);
});

test('assistant marker: during the same visit the cards show and the sentence does not', async (t) => {
  const s = await screen(t);
  s.claude.ideas = ['Bench', 'Fountain'];
  await s.send('Add seats and water');
  assert.equal(s.buttons('Keep as a draft feature').length, 2);
  assert.ok(!s.text().includes(PLAIN));
  assert.ok(!s.text().includes('[Proposal shown'));
});

test('assistant marker: what the owner typed, and the same words in the middle of a reply, stay as they are', async (t) => {
  const s = await screen(t);
  const typed = 'Why does it say [Proposal shown: Bench]?';
  await s.send(typed);
  s.store.db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)')
    .run('mid', s.project.id, 'assistant', `See${NOTE('Bench')} here.`, new Date(Date.now() + 5_000).toISOString());
  s.store.db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)')
    .run('typed', s.project.id, 'user', `Typed${NOTE('Bench')}`, new Date(Date.now() + 6000).toISOString());
  await s.show(s.other);
  await s.show(s.project);
  const b = s.bubbles();
  assert.ok(b.includes(typed));
  assert.ok(b.includes(`See${NOTE('Bench')} here.`));
  assert.ok(b.includes(`Typed${NOTE('Bench')}`));
  assert.ok(!s.text().includes(PLAIN));
});

test('assistant marker: the stored row and the next question to Claude keep the original note', async (t) => {
  const s = await screen(t);
  s.claude.ideas = ['Bench', 'Fountain [big]'];
  await s.send('Add seats and water');
  await s.show(s.other);
  await s.show(s.project);
  const rows = s.store.db.prepare("SELECT content FROM ai_messages WHERE project_id=? AND role='assistant'").all(s.project.id) as { content: string }[];
  assert.deepEqual(rows.map((r) => r.content), [`Reply 1${NOTE('Bench, Fountain [big]')}`]);
  await s.send('Thanks');
  const last = s.claude.sent[s.claude.sent.length - 1];
  assert.ok(last.some((m) => m.role === 'assistant' && m.content === `Reply 1${NOTE('Bench, Fountain [big]')}`));
});
