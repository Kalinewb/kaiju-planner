// GET /api/ideas ("Answers to your ideas", experimental): every idea you wrote that has an answer, a question or waits,
// with what you said that the AI team has not handled yet. And what the switch changes on Needs you.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { setS } from '../server/settings.ts';

const OFF = { error: 'Answers to your ideas is turned off. Turn it on in Settings, Experimental.', code: 'off' };

/** A planner whose clock moves one second with every request, so the order of things is never a tie. */
async function setup(t: TestContext, on = true) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T10:00:00.000Z') });
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (hdr: Record<string, string>, method: string, path: string, body?: unknown) => {
    t.mock.timers.tick(1000);
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: await res.json() as any };
  };
  const { cookie } = await call({}, 'POST', '/api/auth/login', { password: 'correct horse battery' });
  const tokens = new ApiTokens(store.db);
  const as = (hdr: Record<string, string>) => (method: string, path: string, body?: unknown) => call(hdr, method, path, body);
  const token = (scope: string) => as({ authorization: `Bearer ${tokens.create(scope, scope).token}` });
  const you = as({ cookie }); const claude = token('manager');
  if (on) setS(store.db, 'exp_idea_replies', '1');
  const ok = async (r: Promise<{ status: number; json: any }>) => { const x = await r; assert.ok(x.status < 300, JSON.stringify(x.json)); return x.json; };
  const pid: string = (await ok(you('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } }))).id;
  const add = async (by: typeof you, kind: string, data: Record<string, string>, project_id = pid) => (await ok(by('POST', '/api/entities', { kind, project_id, data }))).id as string;
  const ideas = async (q = `?project=${pid}`) => (await ok(you('GET', `/api/ideas${q}`))).ideas as any[];
  const one = async (id: string) => (await ideas()).find((i) => i.id === id);
  const status = (by: typeof you, id: string, to: string, note?: string) => ok(by('POST', `/api/entities/${id}/status`, { status: to, note }));
  const comment = (by: typeof you, id: string, body: string) => ok(by('POST', `/api/entities/${id}/comments`, { body }));
  const said = async (id: string) => (await one(id)).owner_said.map((s: any) => s.text);
  return { store, pid, as, token, you, claude, ok, add, ideas, one, status, comment, said };
}

test('off: a plain 404 that says where to turn it on, also for a project that is not there', async (t) => {
  const { you, pid } = await setup(t, false);
  for (const q of ['', `?project=${pid}`, '?project=nope']) {
    const r = await you('GET', `/api/ideas${q}`);
    assert.equal(r.status, 404); assert.deepEqual(r.json, OFF);
  }
});

test('an unknown project gets the same 404 as Chat', async (t) => {
  const { you, store, add } = await setup(t);
  setS(store.db, 'exp_chat', '1');
  const feature = await add(you, 'feature', { name: 'Not a project' });
  for (const id of ['nope', feature]) {
    const [mine, chat] = [await you('GET', `/api/ideas?project=${id}`), await you('GET', `/api/projects/${id}/chat`)];
    assert.equal(mine.status, 404); assert.deepEqual(mine, chat);
  }
  assert.equal((await you('GET', '/api/ideas?project=')).status, 404, 'an empty id never means every project');
});

test('the owner and all four token levels can read it; without a login it is refused', async (t) => {
  const { you, as, token, add, ideas } = await setup(t);
  await add(you, 'feature', { name: 'Shade map' });
  const mine = await ideas();
  assert.equal(mine.length, 1);
  assert.equal(TOKEN_SCOPES.length, 4);
  for (const scope of TOKEN_SCOPES) {
    const r = await token(scope)('GET', '/api/ideas');
    assert.equal(r.status, 200, scope); assert.deepEqual(r.json.ideas, mine, scope);
  }
  assert.equal((await as({})('GET', '/api/ideas')).status, 401);
});

test('a row has every field, oldest first, in one project or in all; ideas Claude wrote are not there', async (t) => {
  const { you, claude, pid, add, ideas, ok } = await setup(t);
  const a = await add(you, 'feature', { name: 'Shade map', description: 'Where the sun is.' });
  const p2 = (await ok(you('POST', '/api/entities', { kind: 'project', data: { name: 'Shed' } }))).id;
  const b = await add(you, 'feature', { name: 'Lock' }, p2);
  const c = await add(you, 'feature', { name: 'Water plan' });
  await add(claude, 'feature', { name: 'Claude thought of this' });
  const all = await ideas('');
  assert.deepEqual(all.map((i) => i.id), [a, b, c]);
  assert.deepEqual((await ideas()).map((i) => i.id), [a, c]);
  const { at, ...row } = all[0];
  assert.deepEqual(row, { id: a, project_id: pid, project: 'Garden', title: 'Shade map', description: 'Where the sun is.', state: 'waiting', reason: '', decision_id: null, owner_said: [] });
  assert.ok(!Number.isNaN(Date.parse(at)));
});

test('taken on, set aside later, put back, moved on by the owner: each shows the right answer', async (t) => {
  const { you, claude, add, one, status } = await setup(t);
  const id = await add(you, 'feature', { name: 'Shade map' });
  const now = async () => { const i = await one(id); return i && [i.state, i.reason]; };
  await status(claude, id, 'Proposed', 'It helps with planting.');
  assert.deepEqual(await now(), ['taken', 'It helps with planting.']);
  await status(claude, id, 'On hold', 'The map needs more work first.');
  assert.deepEqual(await now(), ['aside', 'The map needs more work first.']);
  await status(you, id, 'Idea');
  assert.deepEqual(await now(), ['waiting', '']);
  await status(you, id, 'Proposed');
  assert.equal(await now(), undefined, 'the old answer does not come back');
  await status(you, id, 'Idea');
  await status(claude, id, 'Rejected', 'It is there already.');
  assert.deepEqual(await now(), ['aside', 'It is there already.']);
});

test('an approved idea on hold has no state', async (t) => {
  const { you, claude, add, one, status, ok } = await setup(t);
  const id = await add(you, 'feature', { name: 'Shade map' });
  await ok(you('POST', `/api/entities/${id}/approve`));
  await status(claude, id, 'On hold', 'Blocked for now.');
  assert.equal(await one(id), undefined);
});

test('a question with a button answer: owner_said has the chosen answer and the words, until the team answers', async (t) => {
  const { you, claude, add, one, said, status, comment, ok, store } = await setup(t);
  setS(store.db, 'exp_chat', '1');
  const id = await add(you, 'feature', { name: 'Shade map' });
  await comment(you, id, 'Mostly for the summer.');
  const q = await add(claude, 'decision', { name: 'Where', question: 'Phone or computer?', options: 'Phone\nComputer', feature_id: id });
  const asked = await one(id);
  assert.deepEqual([asked.state, asked.decision_id, asked.reason], ['question', q, 'Phone or computer?']);
  await ok(you('POST', `/api/entities/${q}/answer`, { choice: 'Phone', text: 'I am outside then.' }));
  const row = await one(id);
  assert.equal(row.state, 'waiting'); assert.equal(row.decision_id, null);
  assert.deepEqual(row.owner_said.map(({ at: _, ...s }: any) => s), [{ text: 'Mostly for the summer.' }, { text: 'Chose: Phone\nI am outside then.', decision_id: q, question: 'Phone or computer?' }]);
  await status(claude, id, 'On hold', 'After the phone app.');
  assert.deepEqual(await said(id), []);
  await status(you, id, 'Idea');
  await comment(you, id, 'The phone app is there now.');
  assert.deepEqual(await said(id), ['The phone app is there now.'], 'nothing that was answered already');
  await comment(you, q, 'A tablet is fine too.');
  assert.deepEqual(await said(id), ['The phone app is there now.', 'A tablet is fine too.']);
});

test('answered on the decision\'s own page (Chat off): the chosen answer is said all the same', async (t) => {
  const { you, claude, add, said, status, ok, one } = await setup(t);
  const id = await add(you, 'feature', { name: 'Shade map' });
  const typed = await add(claude, 'decision', { name: 'Where', question: 'Phone or computer?', feature_id: id });
  await ok(you('PATCH', `/api/entities/${typed}`, { data: { chosen: 'Both' } }));
  assert.equal((await one(id)).state, 'waiting');
  assert.deepEqual(await said(id), ['Chose: Both']);
  const agreed = await add(claude, 'decision', { name: 'Colour', question: 'Which?', chosen: 'Green', feature_id: id });
  assert.deepEqual(await said(id), ['Chose: Both'], 'what Claude filled in is not the owner\'s answer');
  await ok(you('POST', `/api/entities/${agreed}/approve`));
  assert.deepEqual(await said(id), ['Chose: Both', 'Chose: Green']);
  await status(claude, id, 'Proposed', 'Clear now.');
  assert.deepEqual(await said(id), []);
  await ok(you('POST', `/api/entities/${typed}/approve`));
  assert.deepEqual(await said(id), [], 'approving an answer they gave before says nothing new');
});

test('an answer in writing hands the idea back to the team, and a new comment from the team asks again', async (t) => {
  const { you, claude, add, one, said, comment, ok, store } = await setup(t);
  setS(store.db, 'exp_chat', '1');
  const id = await add(you, 'feature', { name: 'Shade map' });
  const q = await add(claude, 'decision', { name: 'Where', question: 'Phone or computer?', options: 'Phone\nComputer', feature_id: id });
  await ok(you('POST', `/api/entities/${q}/answer`, { text: 'What is the difference?' }));
  assert.equal((await one(id)).state, 'waiting');
  assert.deepEqual(await said(id), ['What is the difference?']);
  await comment(claude, q, 'The phone one works outside.');
  assert.equal((await one(id)).state, 'question');
});

test('a question about an idea in another project is refused and nothing is saved', async (t) => {
  const { you, claude, pid, ok, add, store } = await setup(t);
  const other = (await ok(you('POST', '/api/entities', { kind: 'project', data: { name: 'Shed' } }))).id;
  const id = await add(you, 'feature', { name: 'Lock' }, other);
  const r = await claude('POST', '/api/entities', { kind: 'decision', project_id: pid, data: { name: 'Where', feature_id: id } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /"Idea or feature it is about" points to something that does not exist in this project/);
  assert.equal(store.list({ kind: 'decision' }).length, 0);
});

test('every state survives export and import, and Trash and restore', async (t) => {
  const { you, claude, pid, add, ideas, one, status, comment, ok } = await setup(t);
  const [taken, aside, asked, back] = [await add(you, 'feature', { name: 'Taken' }), await add(you, 'feature', { name: 'Aside' }), await add(you, 'feature', { name: 'Asked' }), await add(you, 'feature', { name: 'Back' })];
  await status(claude, taken, 'Proposed', 'Yes.');
  await status(claude, aside, 'On hold', 'Later.');
  const q = await add(claude, 'decision', { name: 'Which?', feature_id: asked });
  await status(claude, back, 'On hold', 'No.'); await status(you, back, 'Idea'); await comment(you, back, 'Look again.');
  const before = await ideas();
  assert.deepEqual(before.map((i) => i.state), ['taken', 'aside', 'question', 'waiting']);
  const plain = (rows: any[]) => rows.map(({ title, state, reason, at, owner_said }) => ({ title, state, reason, at, owner_said }));

  const file = await ok(you('GET', `/api/export?project=${pid}`));
  const copy = (await ok(you('POST', '/api/import', file))).projects[0];
  const copied = await ideas(`?project=${copy}`);
  assert.deepEqual(plain(copied), plain(before));
  assert.ok(copied[2].decision_id && copied[2].decision_id !== q, 'the copy has its own question');

  const { trash_id } = await ok(you('DELETE', `/api/entities/${q}?force=1`));
  assert.equal((await one(asked)).state, 'waiting', 'a deleted question asks nothing');
  await ok(you('POST', `/api/trash/${trash_id}/restore`));
  for (const id of [taken, aside, asked, back]) {
    const gone = await ok(you('DELETE', `/api/entities/${id}?force=1`));
    assert.equal(await one(id), undefined);
    await ok(you('POST', `/api/trash/${gone.trash_id}/restore`));
  }
  assert.deepEqual(await ideas(), before);
});

test('reading a project takes the same number of queries for two ideas as for forty', async (t) => {
  const { you, claude, add, ideas, store } = await setup(t);
  const count = async () => {
    const real = store.db.prepare; let n = 0;
    store.db.prepare = function (sql: string) { n++; return real.call(store.db, sql); } as typeof real;
    try { await ideas(); } finally { store.db.prepare = real; }
    return n;
  };
  const fill = async (n: number) => { for (let i = 0; i < n; i++) await add(claude, 'decision', { name: 'Q', feature_id: await add(you, 'feature', { name: `Idea ${i}` }) }); };
  await fill(2); const few = await count();
  await fill(38);
  assert.ok(few > 0); assert.equal(await count(), few);
});

test('Needs you: a set-aside idea leaves the drafts only while the switch is on; an approved one with edits stays', async (t) => {
  const { you, claude, pid, add, status, ok, store } = await setup(t, false);
  const aside = await add(you, 'feature', { name: 'Aside' });
  const fresh = await add(you, 'feature', { name: 'Fresh' });
  const edited = await add(you, 'feature', { name: 'Edited' });
  const part = await add(you, 'part', { name: 'Paused component' });
  await ok(you('POST', `/api/entities/${edited}/approve`));
  await ok(you('PATCH', `/api/entities/${edited}`, { data: { description: 'New words' } }));
  for (const id of [aside, edited, part]) await status(claude, id, 'On hold', 'Later.');
  const needs = () => ok(you('GET', `/api/projects/${pid}/attention`));
  const off = await needs();
  assert.deepEqual(off, store.attention(pid));
  assert.ok([aside, fresh, edited, part].every((id) => off.drafts.some((d: any) => d.id === id)));
  setS(store.db, 'exp_idea_replies', '1');
  const on = await needs();
  assert.deepEqual(on, { ...off, drafts: off.drafts.filter((d: any) => d.id !== aside), count: off.count - 1 });
  setS(store.db, 'exp_idea_replies', '0');
  assert.deepEqual(await needs(), off);
});
