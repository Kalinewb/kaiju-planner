// Who wrote a field. The app's editor saves every field at once, so a save must make only the changed ones the owner's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, type TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { buildBrief } from '../shared/brief.ts';
import type { Entity } from '../shared/schema.ts';

/** An in-process planner: `owner` is logged in, `claude` uses a token of the given level. */
async function planner(scope: TokenScope = 'drafts') {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  const { token } = new ApiTokens(db).create('loop', scope);
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: 'correct horse battery' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const as = (headers: Record<string, string>) => async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json() as any };
  };
  const owner = as({ cookie });
  const claude = as({ authorization: `Bearer ${token}` });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  /** A task Claude added, then saved by the owner the way the editor does it: every field, with these changes. */
  const savedByOwner = async (changes: Record<string, string>) => {
    const made = await claude('POST', '/api/entities', { kind: 'task', project_id: pid, data: { name: 'Wire it up', description: 'Send the mail', technical_notes: 'Use a queue' } });
    assert.equal(made.status, 201);
    const saved = await owner('PATCH', `/api/entities/${made.json.id}`, { data: { ...made.json.data, ...changes }, flags: {} });
    assert.equal(saved.status, 200);
    return saved.json as Entity;
  };
  return { store, pid, owner, claude, savedByOwner };
}

test('field author: an owner save that changes one field leaves the other Claude-written fields as Claude\'s', async () => {
  const { savedByOwner } = await planner();
  const task = await savedByOwner({ description: 'Send the mail at once' });
  assert.deepEqual(task.prov, { name: 'ai', description: 'user', technical_notes: 'ai' });
});

test('field author: saving with nothing changed relabels nothing, and the brief still says Claude wrote the notes', async () => {
  const { store, pid, savedByOwner } = await planner();
  const task = await savedByOwner({});
  assert.deepEqual(task.prov, { name: 'ai', description: 'ai', technical_notes: 'ai' });
  const brief = buildBrief({ project: store.get(pid), target: task, parts: [], features: [], tasks: [task], decisions: [], links: [] });
  assert.match(brief.markdown, /Technical notes \(written by Claude, not approved\): Use a queue/);
});

test('field author: emptying a Claude-written field makes it yours, and an empty field sent unchanged gets no writer', async () => {
  const { savedByOwner } = await planner();
  const task = await savedByOwner({ technical_notes: '', acceptance: '' });
  assert.equal(task.prov.technical_notes, 'user');
  assert.equal(task.prov.acceptance, undefined);
});

test('field author: a writer the caller names applies, whether or not the value changed', async () => {
  const { store, pid } = await planner();
  const id = store.create({ kind: 'task', project_id: pid, data: { name: 'T', description: 'same' }, prov: { description: 'ai' } }).id;
  assert.equal(store.update(id, { data: { description: 'same' }, prov: { description: 'user' } }).prov.description, 'user');
  assert.equal(store.update(id, { data: { description: 'same' }, prov: { description: 'ai' } }).prov.description, 'ai');
  assert.equal(store.update(id, { data: { description: 'new' }, prov: { description: 'ai' } }).prov.description, 'ai');
  // Naming the writer of one field says nothing about the others sent with it.
  const both = store.update(id, { data: { name: 'T', description: 'newer' }, prov: { description: 'ai' } });
  assert.deepEqual(both.prov, { description: 'ai' });
});

for (const scope of ['drafts', 'manager'] as const) {
  test(`field author: a ${scope} token can still correct its unchanged text, but not text you changed`, async () => {
    const { claude, savedByOwner } = await planner(scope);
    const task = await savedByOwner({ description: 'Send the mail at once' });
    const refused = await claude('PATCH', `/api/entities/${task.id}`, { data: { description: 'Claude again', technical_notes: 'Use a topic' } });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json.protectedFields, ['description']);
    const ok = await claude('PATCH', `/api/entities/${task.id}`, { data: { technical_notes: 'Use a topic' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.technical_notes, 'Use a topic');
    assert.equal(ok.json.data.description, 'Send the mail at once');
    assert.equal(ok.json.prov.technical_notes, 'ai');
  });
}

test('field author: text you wrote stays protected after a save that does not change it', async () => {
  const { owner, claude, pid } = await planner();
  const mine = (await owner('POST', '/api/entities', { kind: 'task', project_id: pid, data: { name: 'Mine', description: 'my words' } })).json;
  await owner('PATCH', `/api/entities/${mine.id}`, { data: { ...mine.data, technical_notes: 'my notes' } });
  const r = await claude('PATCH', `/api/entities/${mine.id}`, { data: { name: 'x', description: 'y', technical_notes: 'z' } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json.protectedFields, ['name', 'description', 'technical_notes']);
});

test('field author: Claude can still move a record it placed, after you save it without moving it', async () => {
  const { claude, owner, store, pid } = await planner();
  const [a, b] = ['A', 'B'].map((name) => store.create({ kind: 'part', project_id: pid, data: { name } }).id);
  const imported = await claude('POST', '/api/bulk', { project_id: pid, issues: [{ name: 'Slow', part: 'A' }] });
  assert.equal(imported.status, 200);
  const issue = store.list({ project_id: pid, kind: 'issue' })[0];
  assert.equal(issue.data.part_id, a);
  await owner('PATCH', `/api/entities/${issue.id}`, { data: { ...issue.data, severity: 'High' } });
  const moved = await claude('PATCH', `/api/entities/${issue.id}`, { data: { part_id: b } });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.data.part_id, b);
});
