import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function setup({ on = true } = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (method: string, path: string, body?: unknown) => call(method, path, body, { cookie });
  const token = async (scope: string) => {
    const r = await owner('POST', '/api/tokens', { name: scope, scope });
    return (method: string, path: string, body?: unknown) => call(method, path, body, { authorization: `Bearer ${r.json.token}` });
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  if (on) await owner('POST', '/api/experimental', { chat: true });
  const decision = (name: string, status: string, data: Record<string, string> = {}) => {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, question: `Which ${name}?`, ...data } });
    store.db.prepare('UPDATE entities SET status = ? WHERE id = ?').run(status, d.id);
    return d.id;
  };
  const chat = (q = '') => owner('GET', `/api/projects/${pid}/chat${q}`);
  return { db, store, owner, token, pid, decision, chat };
}

test('chat: when it is off, the feed answers 404 with code off and says where to turn it on', async () => {
  const { chat, pid, token, db } = await setup({ on: false });
  const r = await chat();
  assert.equal(r.status, 404);
  assert.equal(r.json.code, 'off');
  assert.equal(r.json.error, 'Chat is turned off. Turn it on in Settings, Experimental.');
  const agent = await token('drafts');
  assert.equal((await agent('GET', `/api/projects/${pid}/chat`)).status, 404);
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key LIKE 'chat_seen%'").get(), undefined);
});

test('chat: cards, project messages and the owner reply come back in time order', async () => {
  const { chat, pid, decision, owner, token, store } = await setup();
  const waiting = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  await new Promise((r) => setTimeout(r, 5));
  const agent = await token('manager');
  assert.equal((await agent('POST', `/api/entities/${pid}/comments`, { body: 'Which layout do you want?' })).status, 201);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await owner('POST', `/api/entities/${waiting}/comments`, { body: 'Phone first, please' })).status, 201);
  const r = await chat();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.entries.map((e: any) => e.type), ['card', 'comment', 'comment']);
  const [card, fromClaude, fromYou] = r.json.entries;
  assert.deepEqual({ ...card, at: undefined }, { type: 'card', decision_id: waiting, title: 'layout', question: 'Which layout?', options: ['Simple chat', 'Full form'], buttons: true, state: 'waiting', chosen: '', at: undefined });
  assert.equal(card.at, store.get(waiting).created_at);
  assert.equal(fromClaude.author, 'Claude Code');
  assert.equal(fromClaude.decision_id, undefined);
  assert.deepEqual([fromYou.author, fromYou.body, fromYou.decision_id, fromYou.decision_title], ['You', 'Phone first, please', waiting, 'layout']);
  assert.equal(r.json.waiting, 1);
  assert.equal(r.json.unread, 1);
  assert.equal(r.json.has_more, false);
});

test('chat: a suggested card carries what Claude suggested, and a decision with an answer is not a waiting card', async () => {
  const { chat, decision } = await setup();
  const s = decision('colour', 'Proposed', { options: 'Red\nBlue', chosen: 'Blue' });
  decision('done', 'Approved', { options: 'A\nB', chosen: 'A' });
  decision('kept', 'Not decided', { chosen: 'A' });
  decision('rejected', 'Rejected');
  const r = await chat();
  assert.deepEqual(r.json.entries.map((e: any) => [e.decision_id, e.state, e.chosen]), [[s, 'suggested', 'Blue']]);
  assert.equal(r.json.waiting, 1);
});

test('chat: options written as prose turn the buttons off', async () => {
  const { chat, decision } = await setup();
  decision('many', 'Proposed', { options: Array.from({ length: 9 }, (_, i) => `o${i}`).join('\n') });
  assert.equal((await chat()).json.entries[0].buttons, false);
});

test("chat: an owner 'Chose:' comment is drawn as an answered card at its own time, so Change my answer survives a reload", async () => {
  const { chat, decision, owner, store, pid } = await setup();
  const id = decision('layout', 'Approved', { options: '- Simple chat\n- Full form', chosen: 'Simple chat' });
  await owner('POST', `/api/entities/${id}/comments`, { body: 'Chose: Full form' });
  await new Promise((r) => setTimeout(r, 5));
  await owner('POST', `/api/entities/${id}/comments`, { body: 'Chose: Simple chat\nbecause it is shorter' });
  await owner('POST', `/api/entities/${pid}/comments`, { body: 'Thanks' });
  const r = await chat();
  assert.deepEqual(r.json.entries.map((e: any) => e.type), ['answered', 'answered', 'comment']);
  const [first, second] = r.json.entries;
  assert.deepEqual({ ...second, at: undefined }, { type: 'answered', decision_id: id, title: 'layout', question: 'Which layout?', options: ['Simple chat', 'Full form'], buttons: true, state: 'answered', chosen: 'Simple chat', note: 'because it is shorter', latest: true, at: undefined });
  assert.equal(first.chosen, 'Full form');
  assert.equal(first.latest, false);
  assert.equal(second.at, store.comments(id)[1].at);
  assert.equal(r.json.waiting, 0);
  assert.equal(r.json.unread, 0, 'your own messages are never unread');
});

test('chat: before pages by 50, oldest first', async () => {
  const { chat, pid, store } = await setup();
  const ins = store.db.prepare('INSERT INTO comments (id,entity_id,project_id,author,body,at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 120; i++) ins.run(`c${i}`, pid, pid, 'Claude Code', `m${i}`, `2026-12-01T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`);
  const a = (await chat()).json;
  assert.equal(a.entries.length, 50);
  assert.equal(a.entries[0].body, 'm70');
  assert.equal(a.entries[49].body, 'm119');
  assert.equal(a.has_more, true);
  const b = (await chat(`?before=${encodeURIComponent(a.entries[0].at)}`)).json;
  assert.deepEqual([b.entries[0].body, b.entries[49].body, b.has_more], ['m20', 'm69', true]);
  const c = (await chat(`?before=${encodeURIComponent(b.entries[0].at)}`)).json;
  assert.deepEqual([c.entries.length, c.entries[0].body, c.has_more], [20, 'm0', false]);
  const bad = await chat('?before=yesterday');
  assert.equal(bad.status, 400);
});

test('chat: unread counts only messages from the team that arrived after you last looked', async () => {
  const { chat, pid, token, owner, db } = await setup();
  const agent = await token('manager');
  await agent('POST', `/api/entities/${pid}/comments`, { body: 'one' });
  await owner('POST', `/api/entities/${pid}/comments`, { body: 'mine' });
  assert.equal((await chat()).json.unread, 1);
  await new Promise((r) => setTimeout(r, 5));
  const seen = await owner('POST', `/api/projects/${pid}/chat/seen`);
  assert.equal(seen.status, 200);
  assert.equal((await chat()).json.unread, 0);
  assert.ok(db.prepare('SELECT 1 FROM settings WHERE key = ?').get(`chat_seen:${pid}`));
  await new Promise((r) => setTimeout(r, 5));
  await agent('POST', `/api/entities/${pid}/comments`, { body: 'two' });
  assert.equal((await chat()).json.unread, 1);
});

test('chat: only the owner in the app marks messages as seen; each token power level is refused in its own words', async () => {
  const { pid, token, owner, db } = await setup();
  const path = `/api/projects/${pid}/chat/seen`;
  for (const scope of ['drafts', 'manager']) {
    const r = await (await token(scope))('POST', path);
    assert.equal(r.status, 403, scope);
    assert.equal(r.json.needs_scope, 'admin');
    assert.equal(r.json.error, `This token cannot do that. It has the "${scope}" power level and this needs "admin". Approving, verifying issues, confirming relationships, briefs, settings, imports, AI team reports and deleting projects need an "admin" token. The owner can create a stronger token in Settings, or do it in the app.`);
  }
  for (const scope of ['admin', 'full']) {
    const r = await (await token(scope))('POST', path);
    assert.equal(r.status, 403, scope);
    assert.equal(r.json.error, "Only you can answer your AI team's questions, in the app.");
  }
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key LIKE 'chat_seen%'").get(), undefined);
  assert.equal((await owner('POST', path)).status, 200);
});

test('chat: seen says Chat is off when it is off, and an unknown project is not found', async () => {
  const off = await setup({ on: false });
  const r = await off.owner('POST', `/api/projects/${off.pid}/chat/seen`);
  assert.deepEqual([r.status, r.json.code], [404, 'off']);
  const on = await setup();
  assert.equal((await on.owner('GET', '/api/projects/nope/chat')).status, 404);
});

test('chat: every token power level can read the feed', async () => {
  const { token, pid, decision } = await setup();
  decision('layout', 'Proposed');
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const r = await (await token(scope))('GET', `/api/projects/${pid}/chat`);
    assert.equal(r.status, 200, scope);
    assert.equal(r.json.waiting, 1);
  }
});
