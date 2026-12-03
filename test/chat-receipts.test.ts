// Read and done marks in Chat (experimental, off by default): the read stamp, the mark route and its refusals,
// the History line, the feed with the setting off, receiptFor and what deleting removes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { receiptFor } from '../shared/chatView.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));

async function setup({ chat = true, receipts = true } = {}) {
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
  await owner('POST', '/api/experimental', { chat, chat_receipts: receipts });
  const decision = (name: string, data: Record<string, string> = {}) => {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, question: `Which ${name}?`, ...data } });
    db.prepare("UPDATE entities SET status = 'Proposed' WHERE id = ?").run(d.id);
    return d.id;
  };
  const say = async (on: string, body: string) => (await owner('POST', `/api/entities/${on}/comments`, { body })).json.id as string;
  const marks = () => db.prepare('SELECT comment_id, project_id, state, note, at FROM chat_marks ORDER BY comment_id').all().map((r) => ({ ...r }));
  const readAt = () => (db.prepare('SELECT value FROM settings WHERE key = ?').get(`chat_read:${pid}`) as { value: string } | undefined)?.value;
  return { db, store, owner, token, pid, decision, say, marks, readAt };
}

// ---------- (1) the read stamp ----------

test('chat receipts: a token reading the latest page records when Claude Code read the chat, and marks earlier messages read', async () => {
  const { owner, token, pid, say, readAt } = await setup();
  const first = await say(pid, 'Please make the buttons bigger');
  await tick();
  assert.equal(readAt(), undefined);
  const agent = await token('drafts');
  const r = await agent('GET', `/api/projects/${pid}/chat`);
  assert.equal(r.status, 200);
  const stamp = readAt()!;
  assert.ok(stamp, 'the read time is stored');
  assert.equal(r.json.receipts, true);
  assert.equal(r.json.read_at, stamp);
  await tick();
  const second = await say(pid, 'And the text too');
  const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.equal(readAt(), stamp, 'the owner reading the chat does not count as Claude Code reading it');
  assert.equal(feed.read_at, stamp);
  const byId = Object.fromEntries(feed.entries.map((e: any) => [e.id, e]));
  assert.deepEqual([byId[first].mark, byId[first].mark_at, byId[first].mark_note], ['read', stamp, '']);
  assert.deepEqual([byId[second].mark, byId[second].mark_at], ['sent', byId[second].at]);
});

test('chat receipts: reading an earlier page, or reading with the setting off, never records a read', async () => {
  const { owner, token, pid, say, readAt } = await setup();
  await say(pid, 'Hello');
  const agent = await token('full');
  assert.equal((await agent('GET', `/api/projects/${pid}/chat?before=${encodeURIComponent(new Date().toISOString())}`)).status, 200);
  assert.equal(readAt(), undefined, 'an earlier page is not a read of the chat');
  await owner('POST', '/api/experimental', { chat_receipts: false });
  assert.equal((await agent('GET', `/api/projects/${pid}/chat`)).status, 200);
  assert.equal(readAt(), undefined, 'with the setting off nothing is recorded');
  await owner('POST', '/api/experimental', { chat_receipts: true, chat: false });
  assert.equal((await agent('GET', `/api/projects/${pid}/chat`)).status, 404);
  assert.equal(readAt(), undefined, 'with Chat off nothing is recorded');
});

test('chat receipts: an answer to a question carries its mark too, and Claude Code\'s own messages and waiting cards do not', async () => {
  const { owner, token, pid, decision, say } = await setup();
  const asked = decision('layout', { options: 'Simple\nFull' });
  decision('colour', { options: 'Red\nBlue' });
  assert.equal((await owner('POST', `/api/entities/${asked}/answer`, { choice: 'Simple' })).status, 200);
  const manager = await token('manager');
  assert.equal((await manager('POST', `/api/entities/${pid}/comments`, { body: 'On it' })).status, 201);
  await say(asked, 'One more thing');
  const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  const kinds = feed.entries.map((e: any) => [e.type, e.author ?? null, 'mark' in e, 'id' in e]);
  assert.deepEqual(kinds, [['card', null, false, false], ['answered', null, true, true], ['comment', 'Claude Code', false, false], ['comment', 'You', true, true]]);
  assert.equal(feed.read_at, null);
  assert.equal(feed.entries[1].mark, 'sent');
});

// ---------- (2) the mark route: every power level, and every refusal ----------

for (const scope of ['drafts', 'manager']) {
  test(`chat receipts: a ${scope} token is refused marking a message, with the power level it needs, and nothing is saved`, async () => {
    const { token, pid, say, marks } = await setup();
    const id = await say(pid, 'Fix the login page');
    const r = await (await token(scope))('POST', `/api/comments/${id}/mark`, { state: 'working' });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.match(r.json.error, /needs "admin"/);
    assert.deepEqual(marks(), []);
  });
}

for (const scope of ['admin', 'full']) {
  test(`chat receipts: a token with the ${scope} power level marks a message working and then done, and done replaces working`, async () => {
    const { token, owner, pid, say, marks } = await setup();
    const id = await say(pid, 'Fix the login page');
    const agent = await token(scope);
    const w = await agent('POST', `/api/comments/${id}/mark`, { state: 'working' });
    assert.equal(w.status, 200);
    assert.deepEqual({ ...w.json, mark_at: undefined }, { id, mark: 'working', mark_at: undefined, mark_note: '' });
    assert.deepEqual(marks().map((m: any) => [m.comment_id, m.project_id, m.state, m.note]), [[id, pid, 'working', '']]);
    await tick();
    const d = await agent('POST', `/api/comments/${id}/mark`, { state: 'done', note: '  The login page now works on a phone.  ' });
    assert.equal(d.status, 200);
    assert.equal(d.json.mark_note, 'The login page now works on a phone.');
    const rows = marks() as any[];
    assert.deepEqual(rows.map((m) => [m.comment_id, m.state, m.note]), [[id, 'done', 'The login page now works on a phone.']]);
    assert.ok(rows[0].at > w.json.mark_at);
    const entry = (await owner('GET', `/api/projects/${pid}/chat`)).json.entries.find((e: any) => e.id === id);
    assert.deepEqual([entry.mark, entry.mark_at, entry.mark_note], ['done', d.json.mark_at, 'The login page now works on a phone.']);
  });
}

test('chat receipts: the owner, signed in, is told that Claude Code sets these marks, and nothing is saved', async () => {
  const { owner, pid, say, marks } = await setup();
  const id = await say(pid, 'Hello');
  const r = await owner('POST', `/api/comments/${id}/mark`, { state: 'done' });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'Claude Code sets these marks; you do not need to.');
  assert.deepEqual(marks(), []);
});

test('chat receipts: each refusal says what happened in plain words and leaves the marks unchanged', async () => {
  const { owner, token, store, pid, decision, say, marks } = await setup();
  const mine = await say(pid, 'Fix the login page');
  const onQuestion = await say(decision('layout'), 'Phone first');
  const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'Login' } }).id;
  const onFeature = await say(feature, 'Not in Chat');
  const manager = await token('manager');
  const fromClaude = (await manager('POST', `/api/entities/${pid}/comments`, { body: 'I will start tomorrow' })).json.id;
  const agent = await token('full');
  const mark = (id: string, body: unknown) => agent('POST', `/api/comments/${id}/mark`, body);
  assert.equal((await mark(onQuestion, { state: 'working' })).status, 200, 'a message on a question is in Chat');
  const kept = marks();
  assert.equal(kept.length, 1);

  const cases: [string, unknown, number, RegExp][] = [
    ['no-such-message', { state: 'done' }, 404, /^That message is not there\. .*Read the chat again/],
    [fromClaude, { state: 'done' }, 400, /^Only the owner's own messages and answers can be marked\./],
    [onFeature, { state: 'done' }, 400, /^This message is not in a project's Chat, so it cannot be marked\./],
    [mine, { state: 'finished' }, 400, /^Nothing was marked\. Send "state" as "working" .* or "done"/],
    [mine, {}, 400, /^Nothing was marked\. Send "state"/],
    [mine, { state: 'done', note: 42 }, 400, /^Nothing was marked\. Send "note" as text, or leave it out\.$/],
    [mine, { state: 'done', note: 'x'.repeat(501) }, 400, /^Nothing was marked\. Keep "note" to 500 characters or fewer/],
  ];
  for (const [id, body, status, error] of cases) {
    const r = await mark(id, body);
    assert.equal(r.status, status, `${id} ${JSON.stringify(body)}`);
    assert.match(r.json.error, error);
    assert.deepEqual(marks(), kept);
  }
  assert.equal((await mark(mine, { state: 'done', note: 'x'.repeat(500) })).status, 200, '500 characters is allowed');
  const two = marks();

  await owner('POST', '/api/experimental', { chat_receipts: false });
  let r = await mark(mine, { state: 'working' });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'off');
  assert.equal(r.json.error, 'Read and done marks are turned off. Turn them on in Settings, Experimental.');
  assert.deepEqual(marks(), two);

  await owner('POST', '/api/experimental', { chat_receipts: true, chat: false });
  r = await mark(mine, { state: 'working' });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'off');
  assert.equal(r.json.error, 'Read and done marks are turned off because Chat is off. Turn Chat on in Settings, Experimental.');
  await owner('POST', '/api/experimental', { chat_receipts: false });
  assert.equal((await mark(mine, { state: 'working' })).json.error, 'Read and done marks are turned off. Turn them on in Settings, Experimental.');
  assert.deepEqual(marks(), two, 'turning the setting off deletes no marks');
});

// ---------- (3) History ----------

test('chat receipts: History says in plain words that Claude Code marked a message', async () => {
  const { db, token, pid, say } = await setup();
  const id = await say(pid, 'Fix the login page');
  await (await token('admin'))('POST', `/api/comments/${id}/mark`, { state: 'working' });
  const rows = db.prepare("SELECT summary, actor, via FROM history WHERE action = 'token'").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ summary: 'Marked one of your Chat messages as being worked on or done', actor: 'Claude Code', via: 'admin (admin token)' }]);
  assert.equal(db.prepare("SELECT 1 FROM history WHERE summary LIKE '%/api/comments/%'").get(), undefined);
});

// ---------- (4) with the setting off the feed is exactly as before ----------

test('chat receipts: with the setting off the Chat feed is exactly what it was before, for the owner and for a token', async () => {
  const { owner, token, pid, decision, say } = await setup({ receipts: false });
  const asked = decision('layout', { options: 'Simple\nFull' });
  decision('colour', { options: 'Red\nBlue' });
  await owner('POST', `/api/entities/${asked}/answer`, { choice: 'Full', text: 'It is for a big screen' });
  const mine = await say(pid, 'Fix the login page');
  const agent = await token('full');
  const never = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.deepEqual(Object.keys(never).sort(), ['entries', 'has_more', 'unread', 'waiting']);
  assert.deepEqual((await agent('GET', `/api/projects/${pid}/chat`)).json, never);

  // Turn it on, let Claude Code read and mark, then turn it off again: the feed is the same as if it never was on.
  await owner('POST', '/api/experimental', { chat_receipts: true });
  await agent('GET', `/api/projects/${pid}/chat`);
  assert.equal((await agent('POST', `/api/comments/${mine}/mark`, { state: 'done', note: 'Fixed.' })).status, 200);
  await owner('POST', '/api/experimental', { chat_receipts: false });
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/chat`)).json, never);
  assert.deepEqual((await agent('GET', `/api/projects/${pid}/chat`)).json, never);
});

// ---------- (5) receiptFor ----------

test('chat receipts: receiptFor gives sent, read, working and done by one rule', () => {
  const entry = { at: '2026-12-02T10:00:00.000Z' };
  assert.deepEqual(receiptFor(entry, null), { mark: 'sent', mark_at: entry.at, mark_note: '' });
  assert.deepEqual(receiptFor(entry, undefined, null), { mark: 'sent', mark_at: entry.at, mark_note: '' });
  assert.deepEqual(receiptFor(entry, '2026-12-02T09:59:59.999Z'), { mark: 'sent', mark_at: entry.at, mark_note: '' }, 'read before it was sent');
  assert.deepEqual(receiptFor(entry, entry.at), { mark: 'read', mark_at: entry.at, mark_note: '' }, 'read in the same millisecond');
  assert.deepEqual(receiptFor(entry, '2026-12-02T10:05:00.000Z'), { mark: 'read', mark_at: '2026-12-02T10:05:00.000Z', mark_note: '' });
  const working = { state: 'working', note: '', at: '2026-12-02T10:06:00.000Z' };
  assert.deepEqual(receiptFor(entry, '2026-12-02T10:05:00.000Z', working), { mark: 'working', mark_at: working.at, mark_note: '' });
  assert.deepEqual(receiptFor(entry, null, working), { mark: 'working', mark_at: working.at, mark_note: '' }, 'a mark counts even before any read');
  const done = { state: 'done', note: 'Bigger buttons are in.', at: '2026-12-02T10:30:00.000Z' };
  assert.deepEqual(receiptFor(entry, '2026-12-02T10:05:00.000Z', done), { mark: 'done', mark_at: done.at, mark_note: 'Bigger buttons are in.' });
  assert.deepEqual(receiptFor(entry, '2026-12-02T11:00:00.000Z', done), { mark: 'done', mark_at: done.at, mark_note: 'Bigger buttons are in.' }, 'a later read does not undo done');
  // A done mark later overwritten by working (the row holds only the latest): working it is.
  const reopened = { state: 'working', note: '', at: '2026-12-02T10:45:00.000Z' };
  assert.deepEqual(receiptFor(entry, '2026-12-02T10:05:00.000Z', reopened), { mark: 'working', mark_at: reopened.at, mark_note: '' });
  assert.deepEqual(receiptFor(entry, '2026-12-02T10:05:00.000Z', { state: 'lost', note: 'x', at: '2026-12-02T10:50:00.000Z' }), { mark: 'read', mark_at: '2026-12-02T10:05:00.000Z', mark_note: '' }, 'an unknown state is ignored');
});

// ---------- (6) deleting removes the marks ----------

test('chat receipts: deleting a message, a question or a project removes their marks; marks elsewhere stay', async () => {
  const { token, store, pid, decision, say, marks } = await setup();
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  const a = await say(pid, 'First');
  const b = await say(pid, 'Second');
  const q = decision('layout');
  const c = await say(q, 'On the question');
  const elsewhere = await say(other, 'In the other project');
  const agent = await token('full');
  for (const id of [a, b, c, elsewhere]) assert.equal((await agent('POST', `/api/comments/${id}/mark`, { state: 'working' })).status, 200);
  const ids = () => marks().map((m: any) => m.comment_id).sort();

  assert.equal((await agent('DELETE', `/api/comments/${a}`)).status, 200);
  assert.deepEqual(ids(), [b, c, elsewhere].sort(), 'deleting one message removes its mark');

  assert.equal((await agent('DELETE', `/api/entities/${q}`)).status, 200);
  assert.deepEqual(ids(), [b, elsewhere].sort(), 'deleting a question removes the marks of its messages');

  assert.equal((await agent('DELETE', `/api/entities/${pid}`, { reason: 'test' })).status, 200);
  assert.deepEqual(ids(), [elsewhere], 'deleting a project removes the marks of its messages');

  // Restored messages come back without their marks (marks are not kept in the trash), so they show Read or Sent.
  const trash = store.trash(pid);
  for (const t of trash) store.restore(t.id);
  assert.ok(store.comments(pid).some((x) => x.id === b));
  assert.deepEqual(ids(), [elsewhere]);
});
