import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';

const KEY = 'sk-ant-test-key-abcdefghij1234';
const OFFERED = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const calls: { body: any }[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    calls.push({ body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) };
  };
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  return { db, call, calls };
}

async function ready() {
  const s = setup();
  await s.call('POST', '/api/auth/login', { password: 'correct horse battery' });
  await s.call('POST', '/api/ai/settings', { apiKey: KEY, enabled: true });
  const pid = (await s.call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  const chat = () => s.call('POST', '/api/ai/chat', { project_id: pid, message: 'hello' });
  return { ...s, chat };
}

test('with no model saved, chat sends the first offered model', async () => {
  const { call, calls, chat } = await ready();
  assert.equal((await call('GET', '/api/ai/status')).json.model, OFFERED[0]);
  assert.equal((await chat()).status, 200);
  assert.equal(calls.at(-1)!.body.model, OFFERED[0]);
});

test('the model chosen in Settings is reported and sent to Claude', async () => {
  const { call, calls, chat } = await ready();
  const r = await call('POST', '/api/ai/settings', { model: 'claude-opus-5-5' });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/ai/status')).json.model, 'claude-opus-5-5');
  await chat();
  assert.equal(calls.at(-1)!.body.model, 'claude-opus-5-5');
});

test('an unknown model is refused in plain words and the earlier choice stays', async () => {
  const { call, calls, chat } = await ready();
  await call('POST', '/api/ai/settings', { model: 'claude-opus-5-5' });
  const r = await call('POST', '/api/ai/settings', { model: 'gpt-nonsense' });
  assert.equal(r.status, 400);
  for (const m of OFFERED) assert.ok(r.json.error.includes(m), `error names ${m}`);
  assert.match(r.json.error, /not changed/);
  assert.ok(!r.text.includes(KEY));
  assert.equal((await call('GET', '/api/ai/status')).json.model, 'claude-opus-5-5');
  await chat();
  assert.equal(calls.at(-1)!.body.model, 'claude-opus-5-5');
});

test('a saved model that is no longer offered falls back to the first offered one, without rewriting it', async () => {
  const { db, call, calls, chat } = await ready();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_model', 'claude-old-1')").run();
  const st = (await call('GET', '/api/ai/status')).json;
  assert.equal(st.model, OFFERED[0]);
  assert.deepEqual(st.models, OFFERED);
  await chat();
  assert.equal(calls.at(-1)!.body.model, OFFERED[0]);
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ai_model'").get() as any;
  assert.equal(row.value, 'claude-old-1');
});
