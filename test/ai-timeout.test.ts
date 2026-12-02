import test from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';

const KEY = 'sk-ant-test-key-abcdefghij1234';
const LIMIT_MS = 90_000;

// A Claude call that never answers: the fake fetch only settles when the signal it was given aborts.
function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const signals: AbortSignal[] = [];
  const fetchImpl = ((_url: string, init: any) => new Promise((_resolve, reject) => {
    const signal = init?.signal as AbortSignal | undefined;
    if (signal) signals.push(signal);
    signal?.addEventListener('abort', () => reject(new Error('aborted ' + KEY)));
  })) as unknown as FetchLike;
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  return { call, signals };
}

async function ready() {
  const s = setup();
  await s.call('POST', '/api/auth/login', { password: 'correct horse battery' });
  await s.call('POST', '/api/ai/settings', { apiKey: KEY, enabled: true });
  const pid = (await s.call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  for (const n of ['A', 'B']) await s.call('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: n } });
  return { ...s, pid };
}

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)); };

async function neverAnswers(t: TestContext, path: string, bodyOf: (pid: string) => unknown) {
  const s = await ready();
  const before = (await s.call('GET', `/api/ai/chat/${s.pid}`)).text;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = s.call('POST', path, bodyOf(s.pid));
  await flush();
  assert.equal(s.signals.length, 1, 'the request went to Claude once');
  assert.ok(s.signals[0] instanceof AbortSignal, 'fetch got an AbortSignal');
  t.mock.timers.tick(LIMIT_MS - 1);
  await flush();
  assert.equal(s.signals[0].aborted, false, 'not aborted before 90 seconds');
  t.mock.timers.tick(1);
  const r = await pending;
  assert.equal(s.signals[0].aborted, true);
  assert.equal(r.status, 502);
  assert.match(r.text, /Could not reach Claude/);
  assert.doesNotMatch(r.text, /Something went wrong/);
  assert.ok(!r.text.includes(KEY));
  t.mock.timers.reset();
  assert.equal((await s.call('GET', `/api/ai/chat/${s.pid}`)).text, before, 'nothing saved to the chat history');
}

test('chat: a Claude call that never answers is cut off after 90 seconds, in plain words', async (t) => {
  await neverAnswers(t, '/api/ai/chat', (pid) => ({ project_id: pid, message: 'hello' }));
});

test('suggest-links: a Claude call that never answers is cut off after 90 seconds, in plain words', async (t) => {
  await neverAnswers(t, '/api/ai/suggest-links', (pid) => ({ project_id: pid }));
});
