// Removing a single comment or relationship keeps a copy in the trash, so it can be restored, and it only
// comes back to records that exist: never a comment on nothing or a relationship with a missing end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { question, failureMessage, trashLabel } from '../web/src/purge-confirm.ts';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => { const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) }); const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null }; };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const tok = async (scope: string) => { const t = (await owner('POST', '/api/tokens', { name: scope, scope })).json.token; return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t}` }); };
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  const add = async (kind: string, name: string) => (await owner('POST', '/api/entities', { kind, project_id: pid, data: { name } })).json;
  return { db, store, owner, tok, pid, add };
}

test('a removed comment goes to the trash, named in plain words, and comes back as it was', async () => {
  const { owner, pid, add } = await setup();
  const f = await add('feature', 'Login page');
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'Looks good,\nship it' })).json;
  const del = await owner('DELETE', `/api/comments/${c.id}`);
  assert.equal(del.status, 200); assert.equal(del.json.ok, true); assert.ok(del.json.trash_id);
  assert.equal((await owner('GET', `/api/entities/${f.id}/comments`)).json.length, 0);
  const [row] = (await owner('GET', `/api/trash?project=${pid}`)).json;
  assert.equal(row.id, del.json.trash_id);
  assert.equal(row.kind, 'comment');
  assert.equal(row.title, '"Looks good, ship it" by you on "Login page"');
  assert.equal(row.deleted_by, 'You');
  const back = await owner('POST', `/api/trash/${row.id}/restore`);
  assert.equal(back.status, 200); assert.equal(back.json.id, f.id); // the item it is on
  assert.deepEqual((await owner('GET', `/api/entities/${f.id}/comments`)).json, [c]); // same id, author, words and time
  assert.equal((await owner('GET', '/api/trash')).json.length, 0);
  assert.equal((await owner('POST', `/api/trash/${row.id}/restore`)).status, 409); // not twice
  const history = (await owner('GET', `/api/projects/${pid}/history`)).json as { action: string; summary: string }[];
  assert.ok(history.some((h) => h.action === 'comment removed' && h.summary === 'Removed a comment by You. It can be restored from the trash.'));
  assert.ok(history.some((h) => h.action === 'restored' && h.summary === 'Restored a comment by You on feature "Login page" from the trash'));
});

test('a long comment is shortened in its trash name', async () => {
  const { owner, add } = await setup();
  const f = await add('feature', 'F');
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'x'.repeat(200) })).json;
  await owner('DELETE', `/api/comments/${c.id}`);
  const title = (await owner('GET', '/api/trash')).json[0].title as string;
  assert.equal(title, `"${'x'.repeat(79)}…" by you on "F"`);
});

test('a removed relationship goes to the trash and comes back with its id, confirmation and note', async () => {
  const { owner, pid, add } = await setup();
  const a = await add('feature', 'Search'); const b = await add('feature', 'Login');
  const l = (await owner('POST', '/api/links', { project_id: pid, from_id: a.id, to_id: b.id, type: 'depends_on', confirmed: true, note: 'needs a user' })).json;
  const del = await owner('DELETE', `/api/links/${l.id}`);
  assert.equal(del.status, 200); assert.ok(del.json.trash_id);
  assert.equal((await owner('GET', `/api/projects/${pid}/links`)).json.length, 0);
  const [row] = (await owner('GET', '/api/trash')).json;
  assert.equal(row.kind, 'link');
  assert.equal(row.title, '"Search" needs "Login"');
  const back = await owner('POST', `/api/trash/${row.id}/restore`);
  assert.equal(back.status, 200); assert.equal(back.json.id, a.id);
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/links`)).json, [l]);
  const history = (await owner('GET', `/api/projects/${pid}/history`)).json as { action: string; summary: string }[];
  assert.ok(history.some((h) => h.summary === 'Removed the relationship "Search" needs "Login". It can be restored from the trash.'));
  assert.ok(history.some((h) => h.action === 'restored' && h.summary === 'Restored the relationship "Search" needs "Login" from the trash'));
});

test('a comment whose item was deleted comes back once the item is restored', async () => {
  const { owner, add } = await setup();
  const f = await add('feature', 'Login page');
  const keep = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'stays with the item' })).json;
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'removed first' })).json;
  const comment = (await owner('DELETE', `/api/comments/${c.id}`)).json.trash_id;
  const item = (await owner('DELETE', `/api/entities/${f.id}?reason=gone`)).json.trash_id;
  const early = await owner('POST', `/api/trash/${comment}/restore`);
  assert.equal(early.status, 409);
  assert.equal(early.json.error, 'The feature "Login page" is in the trash. Restore it first, then this comment.');
  assert.equal((await owner('GET', '/api/trash')).json.length, 2); // nothing changed
  assert.equal((await owner('POST', `/api/trash/${item}/restore`)).status, 200);
  assert.deepEqual((await owner('GET', `/api/entities/${f.id}/comments`)).json, [keep]);
  assert.equal((await owner('POST', `/api/trash/${comment}/restore`)).status, 200);
  assert.deepEqual((await owner('GET', `/api/entities/${f.id}/comments`)).json.map((x: any) => x.id), [keep.id, c.id]);
});

test('a comment whose item was deleted for good cannot come back, and says so', async () => {
  const { owner, add } = await setup();
  const f = await add('feature', 'F');
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'hi' })).json;
  const comment = (await owner('DELETE', `/api/comments/${c.id}`)).json.trash_id;
  const item = (await owner('DELETE', `/api/entities/${f.id}`)).json.trash_id;
  await owner('DELETE', `/api/trash/${item}`);
  const r = await owner('POST', `/api/trash/${comment}/restore`);
  assert.equal(r.status, 409);
  assert.match(r.json.error, /deleted for good, so it cannot be restored/);
});

test('a relationship whose other end is in the trash is not restored until that end is back: no dangling link', async () => {
  const { owner, pid, add } = await setup();
  const a = await add('feature', 'Search'); const b = await add('feature', 'Login');
  const l = (await owner('POST', '/api/links', { project_id: pid, from_id: a.id, to_id: b.id, type: 'related', confirmed: true })).json;
  const link = (await owner('DELETE', `/api/links/${l.id}`)).json.trash_id;
  const end = (await owner('DELETE', `/api/entities/${b.id}`)).json.trash_id;
  const early = await owner('POST', `/api/trash/${link}/restore`);
  assert.equal(early.status, 409);
  assert.equal(early.json.error, 'The feature "Login" is in the trash. Restore it first, then this relationship.');
  assert.equal((await owner('GET', `/api/projects/${pid}/links`)).json.length, 0);
  assert.equal((await owner('POST', `/api/trash/${end}/restore`)).status, 200);
  assert.equal((await owner('GET', `/api/projects/${pid}/links`)).json.length, 0); // the removed link did not come back with it
  assert.equal((await owner('POST', `/api/trash/${link}/restore`)).status, 200);
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/links`)).json, [l]);
});

test('a relationship whose end was deleted for good, or that was added again, is refused and nothing changes', async () => {
  const { owner, pid, add } = await setup();
  const a = await add('feature', 'A'); const b = await add('feature', 'B'); const c = await add('feature', 'C');
  const ab = (await owner('POST', '/api/links', { project_id: pid, from_id: a.id, to_id: b.id, type: 'related' })).json;
  const ac = (await owner('POST', '/api/links', { project_id: pid, from_id: a.id, to_id: c.id, type: 'related' })).json;
  const abTrash = (await owner('DELETE', `/api/links/${ab.id}`)).json.trash_id;
  const acTrash = (await owner('DELETE', `/api/links/${ac.id}`)).json.trash_id;
  await owner('DELETE', `/api/trash/${(await owner('DELETE', `/api/entities/${b.id}`)).json.trash_id}`);
  const gone = await owner('POST', `/api/trash/${abTrash}/restore`);
  assert.equal(gone.status, 409); assert.match(gone.json.error, /deleted for good/);
  const again = (await owner('POST', '/api/links', { project_id: pid, from_id: a.id, to_id: c.id, type: 'related' })).json;
  const dup = await owner('POST', `/api/trash/${acTrash}/restore`);
  assert.equal(dup.status, 409); assert.match(dup.json.error, /added again/);
  assert.deepEqual((await owner('GET', `/api/projects/${pid}/links`)).json.map((x: any) => x.id), [again.id]);
});

test('a removed comment in a deleted project waits for the project', async () => {
  const { owner, pid, add } = await setup();
  const f = await add('feature', 'F');
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'hi' })).json;
  const comment = (await owner('DELETE', `/api/comments/${c.id}`)).json.trash_id;
  const project = (await owner('DELETE', `/api/entities/${pid}`)).json.trash_id;
  const early = await owner('POST', `/api/trash/${comment}/restore`);
  assert.equal(early.status, 409); assert.match(early.json.error, /Restore the project first/);
  assert.equal((await owner('POST', `/api/trash/${project}/restore`)).status, 200);
  assert.equal((await owner('POST', `/api/trash/${comment}/restore`)).status, 200);
  assert.equal((await owner('GET', `/api/entities/${f.id}/comments`)).json.length, 1);
});

test('an older trash entry, written before comments and relationships were kept, still restores as before', async () => {
  const { db, owner, pid, add } = await setup();
  // A feature deleted by an earlier version: the row and payload as it wrote them (no chat, no single-row entries).
  const id = randomUUID(); const at = '2026-01-02T03:04:05.000Z';
  const other = await add('feature', 'Other');
  const entity = { id, project_id: pid, kind: 'feature', status: 'Idea', title: 'Old one', data: JSON.stringify({ name: 'Old one' }), prov: '{}', flags: '{}', approved: null, approved_at: null, sort: 1, created_at: at, updated_at: at };
  const payload = {
    entities: [entity], revisions: [], affected: [],
    comments: [{ id: randomUUID(), entity_id: id, project_id: pid, author: 'You', body: 'old note', at }],
    links: [{ id: randomUUID(), project_id: pid, from_id: id, to_id: other.id, type: 'related', confirmed: 1, source: 'user', note: '', created_at: at }],
  };
  const trashId = randomUUID();
  db.prepare('INSERT INTO trash (id,entity_id,kind,title,project_id,deleted_at,deleted_by,reason,payload) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(trashId, id, 'feature', 'Old one', pid, at, 'You', '', JSON.stringify(payload));
  const row = (await owner('GET', '/api/trash')).json.find((t: any) => t.id === trashId);
  assert.equal(row.kind, 'feature'); assert.equal(trashLabel(row.kind), 'Feature');
  const back = await owner('POST', `/api/trash/${trashId}/restore`);
  assert.equal(back.status, 200); assert.equal(back.json.id, id); assert.equal(back.json.title, 'Old one');
  assert.equal((await owner('GET', `/api/entities/${id}/comments`)).json[0].body, 'old note');
  assert.equal((await owner('GET', `/api/projects/${pid}/links`)).json.length, 1);
});

test('token powers are unchanged: removing comments and relationships stays owner-level, restoring them is manager-level', async () => {
  const { owner, tok, pid, add } = await setup();
  const f = await add('feature', 'F'); const g = await add('feature', 'G');
  const c = (await owner('POST', `/api/entities/${f.id}/comments`, { body: 'hi' })).json;
  const l = (await owner('POST', '/api/links', { project_id: pid, from_id: f.id, to_id: g.id, type: 'related' })).json;
  const manager = await tok('manager'); const admin = await tok('admin');
  assert.equal((await manager('DELETE', `/api/comments/${c.id}`)).status, 403);
  assert.equal((await manager('DELETE', `/api/links/${l.id}`)).status, 403);
  const byAdmin = await admin('DELETE', `/api/comments/${c.id}`);
  assert.equal(byAdmin.status, 200);
  assert.equal((await owner('GET', '/api/trash')).json[0].deleted_by, 'Claude Code');
  assert.equal((await manager('POST', `/api/trash/${byAdmin.json.trash_id}/restore`, {})).status, 200);
  assert.equal((await owner('GET', `/api/entities/${f.id}/comments`)).json.length, 1);
});

test('the Trash page names removed comments and relationships in plain words', () => {
  assert.equal(trashLabel('comment'), 'Comment');
  assert.equal(trashLabel('link'), 'Relationship');
  assert.equal(trashLabel('feature'), 'Feature');
  assert.equal(trashLabel('something-new'), 'Item');
  assert.equal(question({ id: 't', kind: 'comment', title: '"Looks good" by you on "Login"' }).body, 'The comment "Looks good" by you on "Login" will be deleted for good. It cannot be restored.');
  assert.equal(question({ id: 't', kind: 'link', title: '"Search" needs "Login"' }).body, 'The relationship "Search" needs "Login" will be deleted for good. It cannot be restored.');
  assert.equal(question({ id: 't', kind: 'feature', title: 'Dark mode' }).body, 'The feature "Dark mode" will be deleted for good. It cannot be restored.');
  assert.equal(failureMessage({ id: 't', kind: 'link', title: '"A" needs "B"' }, new Error('x')), 'Could not delete this relationship for good. Wait a moment, then try again.');
});
