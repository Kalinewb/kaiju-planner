import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { FetchLike } from '../server/ai.ts';

const KEY = 'sk-ant-test-key-abcdefghij1234';
type Reply = { throws?: boolean; status?: number; error?: string; content?: any[] };

async function ready() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  let reply: Reply = {};
  const bodies: any[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (reply.throws) throw new Error('network down ' + KEY);
    const status = reply.status ?? 200;
    return { ok: status < 400, status, json: async () => (status >= 400 ? { error: { message: (reply.error ?? 'boom') + ' ' + KEY } } : { content: reply.content ?? [{ type: 'text', text: 'ok' }] }) };
  };
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  await call('POST', '/api/auth/login', { password: 'correct horse battery' });
  await call('POST', '/api/ai/settings', { apiKey: KEY, enabled: true });
  const pid = (await call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id as string;
  return { db, call, pid, bodies, set: (r: Reply) => { reply = r; } };
}
const chat = (s: Awaited<ReturnType<typeof ready>>, message: unknown) => s.call('POST', '/api/ai/chat', { project_id: s.pid, message });

test('failure messages are plain and never leak the key', async () => {
  const cases: [Reply, number, RegExp][] = [
    [{ throws: true }, 502, /Could not reach Claude/],
    [{ status: 529 }, 502, /overloaded/],
    [{ status: 400, error: 'Your credit balance is too low' }, 502, /no credit/],
  ];
  for (const [reply, status, re] of cases) {
    const s = await ready(); s.set(reply);
    const r = await chat(s, 'hello');
    assert.equal(r.status, status);
    assert.match(r.json.error, re);
    assert.ok(!r.text.includes(KEY));
  }
});

test('an empty or over-long message is refused and Claude is not called', async () => {
  const s = await ready();
  for (const m of ['', '   \n ']) {
    const r = await chat(s, m);
    assert.equal(r.status, 400);
    assert.match(r.json.error, /Write a message first/);
  }
  const long = await chat(s, 'x'.repeat(8001));
  assert.equal(long.status, 400);
  assert.match(long.json.error, /too long/);
  assert.equal(s.bodies.length, 0);
  assert.equal((await chat(s, 'x'.repeat(8000))).status, 200); // exactly the limit is fine
  assert.equal(s.bodies.length, 1);
});

test('only the last 24 earlier turns are sent, starting with a user turn', async () => {
  const s = await ready();
  const ins = s.db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)');
  // 30 saved rows, oldest first; the first row is an assistant reply with no user turn before it.
  for (let i = 0; i < 30; i++) {
    const role = i % 2 === 0 ? 'assistant' : 'user';
    ins.run(randomUUID(), s.pid, role, `m${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
  }
  assert.equal((await chat(s, 'newest')).status, 200);
  const sent = s.bodies[0].messages;
  assert.ok(sent.length <= 25);
  assert.equal(sent[0].role, 'user');
  assert.deepEqual(sent.at(-1), { role: 'user', content: 'newest' });
  assert.equal(sent[0].content, 'm7'); // the last 24 rows are m6..m29; m6 is an assistant row and is dropped
  assert.equal(sent.length, 24); // 23 earlier turns (m7..m29) plus the new one
  assert.ok(!sent.some((m: any) => m.content === 'm0'));
});

test('a proposal part_name matches a component ignoring case and spaces', async () => {
  const s = await ready();
  const part = (await s.call('POST', '/api/entities', { kind: 'part', project_id: s.pid, data: { name: 'Billing Page' } })).json;
  s.set({ content: [{ type: 'tool_use', name: 'propose_feature', input: { name: 'Pay', user_said: 'pay', part_name: '  bILLING page ' } }] });
  const r = await chat(s, 'hi');
  assert.equal(r.json.proposals[0].part_id, part.id);
});

test('suggest-links drops linked pairs and repeats, and returns at most 15', async () => {
  const s = await ready();
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) ids.push((await s.call('POST', '/api/entities', { kind: 'feature', project_id: s.pid, data: { name: `F${i}` } })).json.id);
  assert.equal((await s.call('POST', '/api/links', { project_id: s.pid, from_id: ids[0], to_id: ids[1], type: 'related' })).status, 201);
  const sug = (a: string, b: string, type = 'related') => ({ type: 'tool_use', name: 'suggest_relationship', input: { from_feature_id: a, to_feature_id: b, type, reason: 'r' } });
  const content: any[] = [sug(ids[0], ids[1]), sug(ids[2], ids[3]), sug(ids[2], ids[3])];
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if (i !== j) content.push(sug(ids[i], ids[j], 'depends_on'));
  s.set({ content });
  const r = (await s.call('POST', '/api/ai/suggest-links', { project_id: s.pid })).json;
  const keys = r.suggestions.map((x: any) => `${x.from_id}>${x.to_id}>${x.type}`);
  assert.ok(!keys.includes(`${ids[0]}>${ids[1]}>related`));
  assert.equal(keys.filter((k: string) => k === `${ids[2]}>${ids[3]}>related`).length, 1);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(r.suggestions.length, 15);
});
