// Chat, part two: the owner answers a question in one tap, and Chat's questions leave Needs you and the Dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { questionWaiting } from '../shared/chatView.ts';

const NOT_AN_OPTION = 'That is not one of the options. Pick one of the buttons, or write your answer.';
const OWNER_ONLY = "Only you can answer your AI team's questions, in the app.";
/** tokenMay's refusal in server/app.ts, which drafts and manager tokens get before the route runs. */
const needsAdmin = (scope: string) => `This token cannot do that. It has the "${scope}" power level and this needs "admin". Approving, verifying issues, confirming relationships, briefs, settings, imports, AI team reports and deleting projects need an "admin" token. The owner can create a stronger token in Settings, or do it in the app.`;
const today = () => new Date().toISOString().slice(0, 10);
const tick = () => new Promise((r) => setTimeout(r, 3));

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
  const setChat = async (v: boolean) => assert.equal((await owner('POST', '/api/experimental', { chat: v })).status, 200);
  if (on) await setChat(true);
  const decision = (name: string, status: string, data: Record<string, string> = {}) => {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, question: `Which ${name}?`, ...data } });
    db.prepare('UPDATE entities SET status = ? WHERE id = ?').run(status, d.id);
    return d.id;
  };
  const answer = (id: string, body: unknown) => owner('POST', `/api/entities/${id}/answer`, body);
  /** Everything an answer could change, to check that a refused or failed one changed nothing. */
  const state = (id: string) => ({
    entity: db.prepare('SELECT * FROM entities WHERE id = ?').get(id),
    revisions: db.prepare('SELECT COUNT(*) AS n FROM revisions').get(),
    comments: db.prepare('SELECT * FROM comments ORDER BY rowid').all(),
    history: db.prepare('SELECT COUNT(*) AS n FROM history').get(),
    seen: db.prepare("SELECT * FROM settings WHERE key LIKE 'chat_seen%'").all(),
  });
  return { db, store, owner, token, pid, decision, answer, state, setChat };
}

/** The six fixtures of the spec, plus a feature that waits for the owner for another reason. */
function fixtures(decision: (name: string, status: string, data?: Record<string, string>) => string, store: Store, pid: string) {
  decision('not decided, empty', 'Not decided');
  decision('not decided, chosen', 'Not decided', { chosen: 'A' });
  decision('proposed, empty', 'Proposed', { options: 'A\nB' });
  decision('proposed, suggested', 'Proposed', { options: 'A\nB', chosen: 'B' });
  decision('approved', 'Approved', { chosen: 'A' });
  decision('rejected', 'Rejected');
  const f = store.create({ kind: 'feature', project_id: pid, data: { name: 'Unclear feature' } });
  store.db.prepare("UPDATE entities SET status = 'Needs clarification' WHERE id = ?").run(f.id);
}

test('one set: the Chat cards, what moves to chat_waiting and questionWaiting are the same ids, and the count drops by that many', async () => {
  const { owner, pid, decision, store, setChat } = await setup({ on: false });
  fixtures(decision, store, pid);
  const offAttention = (await owner('GET', `/api/projects/${pid}/attention`)).json;
  const offSummary = (await owner('GET', `/api/projects/${pid}/summary`)).json;
  // With Chat off, the shape is exactly what it was: no new key, and the questions are where they were.
  assert.deepEqual(Object.keys(offAttention).sort(), ['count', 'decide', 'drafts', 'issues_open', 'retest']);
  assert.equal(offSummary.chat_waiting, undefined);
  assert.deepEqual(offAttention, store.attention(pid));
  assert.deepEqual(offSummary, store.summary(pid));

  await setChat(true);
  const waiting = store.list({ project_id: pid }).filter(questionWaiting).map((e) => e.id).sort();
  assert.equal(waiting.length, 3);
  const cards = (await owner('GET', `/api/projects/${pid}/chat`)).json.entries.filter((e: any) => e.type === 'card').map((e: any) => e.decision_id).sort();
  const on = (await owner('GET', `/api/projects/${pid}/attention`)).json;
  const onSummary = (await owner('GET', `/api/projects/${pid}/summary`)).json;
  assert.deepEqual(cards, waiting);
  assert.deepEqual(on.chat_waiting.map((r: any) => r.id).sort(), waiting);
  assert.deepEqual(onSummary.chat_waiting.map((r: any) => r.id).sort(), waiting);
  // Moved, not changed: the rows are the same, the rest of decide stays, and nothing else moves.
  assert.deepEqual([...on.decide, ...on.chat_waiting].sort((a: any, b: any) => a.id.localeCompare(b.id)), [...offAttention.decide].sort((a: any, b: any) => a.id.localeCompare(b.id)));
  assert.ok(on.decide.some((r: any) => r.title === 'Unclear feature'));
  assert.ok(!on.decide.some((r: any) => waiting.includes(r.id)));
  assert.equal(on.count, offAttention.count - waiting.length);
  assert.deepEqual([on.drafts, on.retest, on.issues_open], [offAttention.drafts, offAttention.retest, offAttention.issues_open]);
  assert.deepEqual(onSummary.questions, on.decide);
  const { questions: _q, chat_waiting: _w, ...restOn } = onSummary;
  const { questions: _q2, ...restOff } = offSummary;
  assert.deepEqual(restOn, restOff);
  // The Dashboard's other routes pass the same setting.
  const snap = (await owner('GET', `/api/projects/${pid}/snapshot`)).json;
  assert.deepEqual(snap.summary.chat_waiting.map((r: any) => r.id).sort(), waiting);
  const overview = (await owner('GET', '/api/overview')).json;
  assert.deepEqual(overview[0].summary.chat_waiting.map((r: any) => r.id).sort(), waiting);

  // Turned off again: deep-equal to the output before Chat was ever on.
  await setChat(false);
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/attention`)).json, offAttention);
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/summary`)).json, offSummary);
});

test('answer and seen: every token is refused with its own message, and nothing changes', async () => {
  const { pid, decision, token, state, owner } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  await owner('POST', `/api/entities/${id}/comments`, { body: 'Thinking about it' });
  const before = state(id);
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const agent = await token(scope);
    const afterToken = state(id); // making the token is the owner's own change
    const a = await agent('POST', `/api/entities/${id}/answer`, { choice: 'Simple chat' });
    const s = await agent('POST', `/api/projects/${pid}/chat/seen`, {});
    const message = scope === 'drafts' || scope === 'manager' ? needsAdmin(scope) : OWNER_ONLY;
    assert.deepEqual([a.status, a.json.error], [403, message], `${scope} answer`);
    assert.deepEqual([s.status, s.json.error], [403, message], `${scope} seen`);
    assert.deepEqual(state(id), afterToken, scope);
  }
  assert.deepEqual(state(id).entity, before.entity);
  assert.deepEqual(state(id).comments, before.comments);
  assert.deepEqual(state(id).seen, []);
});

test('answer: the owner picks a button, and it is chosen, dated, approved and said once in a comment', async () => {
  const { store, decision, answer, owner, pid } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  const r = await answer(id, { choice: 'Simple chat' });
  assert.equal(r.status, 200);
  const d = store.get(id);
  assert.equal(d.data.chosen, 'Simple chat');
  assert.equal(d.data.decided_on, today());
  assert.equal(d.status, 'Approved');
  assert.equal(d.approved?.chosen, 'Simple chat');
  assert.deepEqual([d.prov.chosen, d.prov.decided_on], ['user', 'user']);
  assert.deepEqual(store.comments(id).map((c) => [c.author, c.body]), [['You', 'Chose: Simple chat']]);
  assert.equal(r.json.decision.status, 'Approved');
  assert.equal(r.json.comment.body, 'Chose: Simple chat');
  assert.equal(questionWaiting(d), false);
  const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.deepEqual(feed.entries.map((e: any) => [e.type, e.chosen, e.latest]), [['answered', 'Simple chat', true]]);
  assert.equal(feed.waiting, 0);
  assert.equal((await owner('GET', `/api/projects/${pid}/attention`)).json.chat_waiting.length, 0);
});

test('answer: Agree on a suggested card, and a choice with words of its own', async () => {
  const { store, decision, answer } = await setup();
  // Claude's suggestion need not be one of the buttons: Agree accepts exactly what is suggested.
  const id = decision('colour', 'Proposed', { options: 'Red\nBlue', chosen: 'Green, like the logo' });
  assert.equal((await answer(id, { choice: 'Green, like the logo' })).status, 200);
  const d = store.get(id);
  assert.deepEqual([d.status, d.data.chosen, d.prov.chosen], ['Approved', 'Green, like the logo', 'user']);
  const other = decision('size', 'Proposed', { options: 'Small\nLarge' });
  assert.equal((await answer(other, { choice: 'Large', text: 'Phones first, please' })).status, 200);
  assert.deepEqual(store.comments(other).map((c) => c.body), ['Chose: Large\nPhones first, please']);
});

test('answer: a choice that is not a button is refused and writes nothing', async () => {
  const { decision, answer, state, db } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form', chosen: 'Full form' });
  const many = decision('many', 'Not decided', { options: Array.from({ length: 9 }, (_, i) => `Option ${i + 1}`).join('\n') });
  const waiting = decision('waiting', 'Not decided', { options: 'A\nB' });
  db.prepare("UPDATE entities SET data = json_set(data, '$.chosen', '') WHERE id = ?").run(waiting);
  const before = [state(id), state(many), state(waiting)];
  for (const [target, body] of [
    [id, { choice: 'Something else' }],
    [id, { choice: 'Simple' }],
    [id, { choice: 42 }],
    [many, { choice: 'Option 1' }], // nine options: no buttons, so only a written answer
    [waiting, { choice: 'C' }],
  ] as const) {
    const r = await answer(target, body);
    assert.deepEqual([r.status, r.json.error], [400, NOT_AN_OPTION], JSON.stringify(body));
  }
  const empty = await answer(id, {});
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /Pick one of the buttons, or write your answer/);
  assert.deepEqual([state(id), state(many), state(waiting)], before);
});

test('answer: text alone adds only a comment and the question stays waiting', async () => {
  const { store, decision, answer, owner, pid } = await setup();
  const id = decision('layout', 'Proposed', { options: 'A\nB' });
  const before = store.get(id);
  const r = await answer(id, { text: 'Can you show me both first?' });
  assert.equal(r.status, 200);
  const d = store.get(id);
  assert.deepEqual([d.status, d.data.chosen ?? '', d.approved, d.updated_at], ['Proposed', '', null, before.updated_at]);
  assert.deepEqual(store.comments(id).map((c) => [c.author, c.body]), [['You', 'Can you show me both first?']]);
  assert.ok(questionWaiting(d));
  const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.deepEqual(feed.entries.map((e: any) => e.type), ['card', 'comment']);
});

test('answer: Change my answer replaces the choice, keeps the first approved version, and a manager token cannot change it', async () => {
  const { store, decision, answer, owner, pid, token } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  assert.equal((await answer(id, { choice: 'Simple chat' })).status, 200);
  await tick();
  assert.equal((await answer(id, { choice: 'Full form' })).status, 200);
  const d = store.get(id);
  assert.deepEqual([d.status, d.data.chosen, d.approved?.chosen], ['Approved', 'Full form', 'Full form']);
  const revisions = store.revisions(id);
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].data.chosen, 'Simple chat');
  assert.deepEqual(store.comments(id).map((c) => c.body), ['Chose: Simple chat', 'Chose: Full form']);
  const feed = (await owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.deepEqual(feed.entries.map((e: any) => [e.chosen, e.latest]), [['Simple chat', false], ['Full form', true]]);
  const manager = await token('manager');
  const r = await manager('PATCH', `/api/entities/${id}`, { data: { chosen: 'Something Claude prefers' } });
  assert.equal(r.status, 409);
  assert.equal(store.get(id).data.chosen, 'Full form');
});

test('answer: a failure part way through leaves nothing changed', async () => {
  const { decision, answer, state, db, store } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  const approvedBefore = decision('kept', 'Proposed', { options: 'A\nB' });
  assert.equal((await answer(approvedBefore, { choice: 'A' })).status, 200);
  const before = [state(id), state(approvedBefore)];
  // The last write (the comment) fails, after the choice and the approval were written.
  db.exec("CREATE TRIGGER fail_comment BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
  const r = await answer(id, { choice: 'Simple chat' });
  assert.equal(r.status, 500);
  const changed = await answer(approvedBefore, { choice: 'B', text: 'On second thought' });
  assert.equal(changed.status, 500);
  db.exec('DROP TRIGGER fail_comment');
  assert.deepEqual([state(id), state(approvedBefore)], before);
  assert.equal(store.revisions(approvedBefore).length, 0);
  // And nothing is left half-open: the next answer works.
  assert.equal((await answer(id, { choice: 'Full form' })).status, 200);
  assert.equal(store.get(id).data.chosen, 'Full form');
});

test('answer: with Chat off, or on something that is not a question, nothing is written', async () => {
  const off = await setup({ on: false });
  const id = off.decision('layout', 'Proposed', { options: 'A\nB' });
  const before = off.state(id);
  const r = await off.answer(id, { choice: 'A' });
  assert.deepEqual([r.status, r.json.code, r.json.error], [404, 'off', 'Chat is turned off. Turn it on in Settings, Experimental.']);
  assert.deepEqual(off.state(id), before);
  const on = await setup();
  const feature = on.store.create({ kind: 'feature', project_id: on.pid, data: { name: 'F' } }).id;
  const bad = await on.answer(feature, { text: 'hello' });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /Only a question/);
  assert.deepEqual(on.store.comments(feature), []);
  assert.equal((await on.answer('no-such-id', { text: 'hello' })).status, 404);
});

test('export, then import: the answered decision keeps its revision and its comments', async () => {
  const { decision, answer, owner, pid } = await setup();
  const id = decision('layout', 'Proposed', { options: '- Simple chat\n- Full form' });
  await answer(id, { choice: 'Simple chat' });
  await tick();
  await answer(id, { choice: 'Full form', text: 'Changed my mind' });
  const file = (await owner('GET', `/api/export?project=${pid}`)).json;
  const other = await setup({ on: false });
  const r = await other.owner('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d = other.store.list({ kind: 'decision' }).find((e) => e.title === 'layout')!;
  assert.deepEqual([d.status, d.data.chosen, d.approved?.chosen], ['Approved', 'Full form', 'Full form']);
  assert.deepEqual(other.store.revisions(d.id).map((x) => x.data.chosen), ['Simple chat']);
  assert.deepEqual(other.store.comments(d.id).map((c) => [c.author, c.body]), [['You', 'Chose: Simple chat'], ['You', 'Chose: Full form\nChanged my mind']]);
});
