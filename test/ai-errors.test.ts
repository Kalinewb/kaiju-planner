import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';

const KEY = 'sk-ant-test-key-abcdefghij1234';
type Reply = { throws?: boolean; status?: number; json?: () => Promise<any> };

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  let reply: Reply = {};
  let fetches = 0;
  const fetchImpl: FetchLike = async () => {
    fetches++;
    if (reply.throws) throw new Error('network down ' + KEY);
    const status = reply.status ?? 200;
    return { ok: status < 400, status, json: reply.json ?? (async () => ({ content: [{ type: 'text', text: 'ok' }] })) };
  };
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  return { call, set: (r: Reply) => { reply = r; }, fetches: () => fetches };
}

async function ready() {
  const s = setup();
  await s.call('POST', '/api/auth/login', { password: 'correct horse battery' });
  await s.call('POST', '/api/ai/settings', { apiKey: KEY, enabled: true });
  const pid = (await s.call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  return { ...s, pid };
}

const UNREADABLE = /Claude sent an answer the planner could not read\. Try again/;

async function failsAndSavesNothing(s: Awaited<ReturnType<typeof ready>>, message: string, status: number, re: RegExp) {
  const before = (await s.call('GET', `/api/ai/chat/${s.pid}`)).text;
  const r = await s.call('POST', '/api/ai/chat', { project_id: s.pid, message });
  assert.equal(r.status, status);
  assert.match(r.text, re);
  assert.doesNotMatch(r.text, /Something went wrong/);
  assert.ok(!r.text.includes(KEY));
  assert.equal((await s.call('GET', `/api/ai/chat/${s.pid}`)).text, before);
}

test('chat: a fetch that throws says Claude could not be reached', async () => {
  const s = await ready(); s.set({ throws: true });
  await failsAndSavesNothing(s, 'hello', 502, /Could not reach Claude/);
});

test('chat: 529 says Claude is overloaded', async () => {
  const s = await ready(); s.set({ status: 529, json: async () => ({ error: { message: 'x' } }) });
  await failsAndSavesNothing(s, 'hello', 502, /overloaded/);
});

test('chat: 400 about credit says there is no credit', async () => {
  const s = await ready(); s.set({ status: 400, json: async () => ({ error: { message: 'Your credit balance is too low' } }) });
  await failsAndSavesNothing(s, 'hello', 502, /no credit/);
});

test('chat: an ok reply that is not JSON gets the plain message, not a server error', async () => {
  const s = await ready(); s.set({ json: async () => { throw new SyntaxError('Unexpected token <'); } });
  await failsAndSavesNothing(s, 'hello', 502, UNREADABLE);
});

test('chat: an ok reply with no content list gets the plain message', async () => {
  const s = await ready(); s.set({ json: async () => ({}) });
  await failsAndSavesNothing(s, 'hello', 502, UNREADABLE);
  s.set({ json: async () => ({ content: 'nope' }) });
  await failsAndSavesNothing(s, 'hello', 502, UNREADABLE);
});

test('chat: a message that is too long is refused before Claude is called', async () => {
  const s = await ready();
  await failsAndSavesNothing(s, 'x'.repeat(8001), 400, /too long/);
  assert.equal(s.fetches(), 0);
});

test('chat: failures leave earlier history untouched', async () => {
  const s = await ready();
  assert.equal((await s.call('POST', '/api/ai/chat', { project_id: s.pid, message: 'first' })).status, 200);
  assert.equal((await s.call('GET', `/api/ai/chat/${s.pid}`)).json.length, 2);
  s.set({ json: async () => ({}) });
  await failsAndSavesNothing(s, 'second', 502, UNREADABLE);
  s.set({ throws: true });
  await failsAndSavesNothing(s, 'third', 502, /Could not reach Claude/);
  assert.equal((await s.call('GET', `/api/ai/chat/${s.pid}`)).json.length, 2);
});

test('suggest-links: an unreadable reply gets the plain 502', async () => {
  const s = await ready();
  for (const n of ['A', 'B']) await s.call('POST', '/api/entities', { kind: 'feature', project_id: s.pid, data: { name: n } });
  s.set({ json: async () => ({}) });
  const r = await s.call('POST', '/api/ai/suggest-links', { project_id: s.pid });
  assert.equal(r.status, 502);
  assert.match(r.text, UNREADABLE);
  assert.doesNotMatch(r.text, /Something went wrong/);
});
