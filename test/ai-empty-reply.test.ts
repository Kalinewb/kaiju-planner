import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';

// Claude answers with the given content blocks; the project starts with no features.
async function ready(content: unknown[]) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ content }) });
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  await call('POST', '/api/auth/login', { password: 'correct horse battery' });
  await call('POST', '/api/ai/settings', { apiKey: 'sk-ant-test-key-abcdefghij1234', enabled: true });
  const pid: string = (await call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  const saved = async () => (await call('GET', `/api/ai/chat/${pid}`)).json.map((m: { role: string; content: string }) => [m.role, m.content]);
  return { call, pid, store, saved };
}

const NO_ANSWER = 'I did not manage to answer that. Could you rephrase it?';
const PLEASE_CHECK = 'Here is what I understood so far. Please check it. It is only a draft until you accept and approve it.';

test('chat: an answer with no text and no proposal asks the owner to rephrase, and saves that', async () => {
  for (const content of [[], [{ type: 'text', text: '  \n ' }]]) {
    const s = await ready(content);
    const r = await s.call('POST', '/api/ai/chat', { project_id: s.pid, message: 'hello' });
    assert.equal(r.status, 200);
    assert.equal(r.json.reply, NO_ANSWER);
    assert.deepEqual(r.json.proposals, []);
    assert.deepEqual(await s.saved(), [['user', 'hello'], ['assistant', NO_ANSWER]]);
  }
});

test('chat: an answer with only a proposal asks the owner to check it, and creates no feature', async () => {
  const s = await ready([{ type: 'tool_use', name: 'propose_feature', input: { name: 'Reminders', user_said: 'remind me' } }]);
  const r = await s.call('POST', '/api/ai/chat', { project_id: s.pid, message: 'remind me' });
  assert.equal(r.status, 200);
  assert.equal(r.json.reply, PLEASE_CHECK);
  assert.equal(r.json.proposals.length, 1);
  assert.deepEqual(r.json.proposals[0].data, { name: 'Reminders' });
  assert.equal(r.json.proposals[0].user_said, 'remind me');
  assert.deepEqual(await s.saved(), [['user', 'remind me'], ['assistant', `${PLEASE_CHECK}\n\n[Proposal shown: Reminders]`]]);
  assert.deepEqual(s.store.list({ project_id: s.pid, kind: 'feature' }), []);
});
