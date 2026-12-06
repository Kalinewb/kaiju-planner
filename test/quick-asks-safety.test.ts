// Ask Claude Code from a question: sending a request changes nothing but the conversation, and a session that follows
// the request's order never takes a question away from the owner. The setting itself is off until someone turns it on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { cardFor, questionWaiting } from '../shared/chatView.ts';
import { QUICK_ASKS } from '../shared/quickAsks.ts';

const OPTIONS = 'Simple chat\nFull form';
const REPLY = 'I recommend Simple chat, because it is easiest on a phone.';

async function setup() {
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
  assert.equal((await owner('POST', '/api/experimental', { chat: true })).status, 200);
  /** A question the owner wrote. */
  const decision = (status: string, data: Record<string, string> = {}) => {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name: 'Layout', question: 'Which layout?', options: OPTIONS, ...data } });
    db.prepare('UPDATE entities SET status = ? WHERE id = ?').run(status, d.id);
    return d.id;
  };
  /** The owner taps "Suggest an answer". */
  const askToSuggest = async (id: string) => assert.equal((await owner('POST', `/api/entities/${id}/answer`, { text: QUICK_ASKS.suggest.text })).status, 200);
  const row = (id: string) => db.prepare('SELECT * FROM entities WHERE id = ?').get(id);
  const state = (id: string) => ({
    entity: row(id),
    revisions: db.prepare('SELECT * FROM revisions ORDER BY rowid').all(),
    links: db.prepare('SELECT * FROM links ORDER BY rowid').all(),
    comments: store.comments(id).map((c) => [c.author, c.body]),
    history: (db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number }).n,
  });
  return { db, store, owner, token, pid, decision, askToSuggest, row, state };
}

test('quick asks: the owner sending either request adds one comment of their own and changes nothing else', async () => {
  const { store, owner, decision, state } = await setup();
  for (const [status, data] of [['Not decided', {}], ['Proposed', { chosen: 'Full form' }]] as const) {
    const id = decision(status, data);
    for (const { text } of Object.values(QUICK_ASKS)) {
      const before = state(id);
      const card = cardFor(store.get(id));
      assert.equal((await owner('POST', `/api/entities/${id}/answer`, { text })).status, 200);
      assert.deepEqual(state(id), { ...before, comments: [...before.comments, ['You', text]], history: before.history + 1 });
      assert.ok(questionWaiting(store.get(id)));
      assert.deepEqual(cardFor(store.get(id)), card);
    }
  }
});

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  test(`quick asks: a ${scope} token cannot send a request in the owner's name`, async () => {
    const { token, decision, state } = await setup();
    const id = decision('Not decided');
    const agent = await token(scope);
    const before = state(id);
    for (const { text } of Object.values(QUICK_ASKS))
      assert.equal((await agent('POST', `/api/entities/${id}/answer`, { text })).status, 403);
    assert.deepEqual(state(id), before);
  });
}

test('quick asks: a drafts session is refused at the comment, so the question stays as it was', async () => {
  const { store, token, decision, askToSuggest, state } = await setup();
  const id = decision('Not decided');
  await askToSuggest(id);
  const drafts = await token('drafts');
  const before = state(id);
  const card = cardFor(store.get(id));
  const r = await drafts('POST', `/api/entities/${id}/comments`, { body: REPLY });
  assert.equal(r.status, 403);
  assert.equal(r.json.needs_scope, 'manager');
  assert.deepEqual(state(id), before);
  assert.ok(questionWaiting(store.get(id)));
  assert.equal(card?.state, 'waiting');
  assert.deepEqual(cardFor(store.get(id)), card);
});

test('quick asks: a manager session on its own unapproved question ends with a suggestion the owner can agree to', async () => {
  const { store, token, pid, askToSuggest } = await setup();
  const manager = await token('manager');
  const made = await manager('POST', '/api/entities', { kind: 'decision', project_id: pid, data: { name: 'Layout', question: 'Which layout?', options: OPTIONS } });
  assert.equal(made.status, 201);
  const id: string = made.json.id;
  assert.deepEqual([store.get(id).status, store.get(id).approved], ['Not decided', null]);
  await askToSuggest(id);
  assert.equal((await manager('POST', `/api/entities/${id}/comments`, { body: REPLY })).status, 201);
  assert.equal((await manager('POST', `/api/entities/${id}/status`, { status: 'Proposed', note: 'See my comment above.' })).status, 200);
  assert.equal((await manager('PATCH', `/api/entities/${id}`, { data: { chosen: 'Simple chat' } })).status, 200);
  const d = store.get(id);
  assert.ok(questionWaiting(d));
  const card = cardFor(d);
  assert.deepEqual([card?.state, card?.chosen], ['suggested', 'Simple chat']);
});

// An approved question that waits again: the owner approved it once, then set it back.
for (const start of ['Not decided', 'Proposed']) {
  test(`quick asks: a manager session on an approved question that is ${start} replies in Chat and cannot fill in the answer`, async () => {
    const { store, owner, token, pid, decision, askToSuggest, row } = await setup();
    const id = decision('Proposed');
    assert.equal((await owner('POST', `/api/entities/${id}/approve`)).status, 200);
    assert.equal((await owner('POST', `/api/entities/${id}/status`, { status: start })).status, 200);
    assert.ok(store.get(id).approved);
    assert.equal(cardFor(store.get(id))?.state, 'waiting');
    await askToSuggest(id);
    const manager = await token('manager');
    assert.equal((await manager('POST', `/api/entities/${id}/comments`, { body: REPLY })).status, 201);
    const comments = store.comments(id).length;
    assert.equal((await manager('POST', `/api/entities/${id}/status`, { status: 'Proposed', note: 'See my comment above.' })).status, 200);
    // Already Proposed, nothing changes and no note is written: the comment is the reply either way.
    assert.equal(store.comments(id).length, comments + (start === 'Proposed' ? 0 : 1));
    const before = row(id);
    assert.equal((await manager('PATCH', `/api/entities/${id}`, { data: { chosen: 'Simple chat' } })).status, 409);
    assert.deepEqual(row(id), before);
    const d = store.get(id);
    assert.ok(questionWaiting(d));
    assert.equal(cardFor(d)?.state, 'waiting');
    const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json.entries;
    assert.ok(feed.some((e: any) => e.type === 'card' && e.decision_id === id));
    assert.ok(feed.some((e: any) => e.type === 'comment' && e.decision_id === id && e.author === 'Claude Code' && e.body === REPLY));
  });
}

test('quick asks: the setting is off by default, and turning it on or off changes only that setting', async () => {
  const { db, owner } = await setup();
  const get = async () => (await owner('GET', '/api/experimental')).json;
  const before = await get();
  assert.equal(before.quick_answers, false);
  for (const [quick_answers, value] of [[true, '1'], [false, '0']] as const) {
    const r = await owner('POST', '/api/experimental', { quick_answers });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ...before, quick_answers });
    assert.deepEqual(await get(), { ...before, quick_answers });
    assert.equal((db.prepare("SELECT value FROM settings WHERE key = 'exp_quick_answers'").get() as { value: string }).value, value);
  }
});
