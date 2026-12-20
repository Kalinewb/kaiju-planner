// Restoring one deleted comment or relationship from the Trash is refused, in plain words and with nothing changed,
// when it is restored twice, when the same record is back by another route, or when the entry is damaged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const a = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search' } }).id;
  const b = store.create({ kind: 'feature', project_id: pid, data: { name: 'Login' } }).id;
  return { store, pid, a, b };
}
const count = (store: Store, table: string) => (store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const entry = (store: Store, id: string) => store.db.prepare('SELECT * FROM trash WHERE id = ?').get(id) as { restored_at: string | null; payload: string };
type Payload = { comments: Record<string, any>[]; links: Record<string, any>[] };

function refused(store: Store, trashId: string, message: string) {
  const comments = count(store, 'comments'); const links = count(store, 'links');
  assert.throws(() => store.restore(trashId), (x: any) => x.status === 409 && x.message === message);
  assert.equal(entry(store, trashId).restored_at, null, 'the trash entry is not marked restored');
  assert.equal(count(store, 'comments'), comments, 'no comment was added');
  assert.equal(count(store, 'links'), links, 'no relationship was added');
}

function deletedComment() {
  const s = setup();
  const c = s.store.addComment(s.a, 'Please check this');
  const trashId = s.store.removeComment(c.id);
  return { ...s, c, trashId };
}
function deletedLink() {
  const s = setup();
  const l = s.store.addLink({ project_id: s.pid, from_id: s.a, to_id: s.b, type: 'depends_on', note: '' });
  const trashId = s.store.removeLink(l.id);
  return { ...s, l, trashId };
}

test('a comment whose id is back by another route is refused and nothing changes', () => {
  const { store, c, trashId } = deletedComment();
  const row = (JSON.parse(entry(store, trashId).payload) as Payload).comments[0];
  store.db.prepare('INSERT INTO comments (id,entity_id,project_id,author,body,at) VALUES (?,?,?,?,?,?)').run(row.id, row.entity_id, row.project_id, row.author, row.body, row.at);
  assert.equal(row.id, c.id);
  refused(store, trashId, 'That comment is back already. Nothing was changed.');
});

test('a relationship whose id is back by another route is refused and nothing changes', () => {
  const { store, trashId } = deletedLink();
  const r = (JSON.parse(entry(store, trashId).payload) as Payload).links[0];
  store.db.prepare('INSERT INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(r.id, r.project_id, r.from_id, r.to_id, r.type, r.confirmed, r.source, r.note, r.created_at);
  refused(store, trashId, 'That relationship is back already. Nothing was changed.');
});

test('a relationship that was added again is refused and nothing changes', () => {
  const { store, pid, a, b, trashId } = deletedLink();
  store.addLink({ project_id: pid, from_id: a, to_id: b, type: 'depends_on', note: '' });
  refused(store, trashId, 'That relationship has been added again, so there is nothing to restore. You can delete this entry from the trash.');
});

test('an entry with no comment or relationship row is refused as damaged and nothing changes', async () => {
  const damaged = 'This entry in the trash is damaged, so it cannot be restored. You can delete it from the trash.';
  for (const make of [deletedComment, deletedLink]) {
    const { store, trashId } = make();
    store.db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(JSON.stringify({ entities: [], comments: [], revisions: [], links: [], affected: [] }), trashId);
    refused(store, trashId, damaged);
  }
  // The same refusal reaches the API as a 409 with the message.
  const { store, trashId } = deletedLink();
  store.db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(JSON.stringify({ entities: [], comments: [], revisions: [], links: [], affected: [] }), trashId);
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const res = await app.request(`/api/trash/${trashId}/restore`, { method: 'POST', headers: { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] } });
  assert.equal(res.status, 409);
  assert.equal((await res.json() as any).error, damaged);
  assert.equal(entry(store, trashId).restored_at, null);
});
