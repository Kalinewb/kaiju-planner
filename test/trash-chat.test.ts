import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { chatHistory } from '../server/ai.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const say = (pid: string, id: string, role: 'user' | 'assistant', content: string, at: string) =>
    db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)').run(id, pid, role, content, at);
  const pid = project('P'); const other = project('Other');
  // Saved out of time order, and two share a time with ids that sort the wrong way round: the order shown must survive.
  say(pid, 'm3', 'user', 'third', '2026-01-02T00:00:00.000Z');
  say(pid, 'z', 'user', 'first', '2026-01-01T00:00:00.000Z');
  say(pid, 'a', 'assistant', 'second', '2026-01-01T00:00:00.000Z');
  say(other, 'o1', 'user', 'other project', '2026-01-01T00:00:00.000Z');
  return { db, store, pid, other };
}

test('deleting a project takes its assistant chat to the trash, and restoring brings it back in order', () => {
  const { db, store, pid, other } = setup();
  const before = chatHistory(db, pid);
  assert.deepEqual(before.map((m) => m.content), ['first', 'second', 'third']);
  const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'F' } });
  store.restore(store.remove(feature.id, false));
  assert.deepEqual(chatHistory(db, pid), before); // deleting one record leaves the chat alone

  const trashId = store.remove(pid, false);
  assert.deepEqual(chatHistory(db, pid), []);
  assert.ok(!JSON.stringify(store.trash()).includes('second')); // the trash list does not carry the chat
  assert.equal(chatHistory(db, other).length, 1);

  store.restore(trashId);
  assert.deepEqual(chatHistory(db, pid), before);
  assert.equal(chatHistory(db, other).length, 1);
});

test('the chat moves in the same transaction as the project: a failure changes nothing', () => {
  const { db, store, pid } = setup();
  const before = chatHistory(db, pid);
  const failOn = (what: string) => db.exec(`CREATE TRIGGER fail BEFORE ${what} BEGIN SELECT RAISE(ABORT, 'boom'); END`);

  failOn('INSERT ON trash');
  assert.throws(() => store.remove(pid, false), /boom/);
  assert.deepEqual(chatHistory(db, pid), before);
  db.exec('DROP TRIGGER fail');

  const trashId = store.remove(pid, false);
  failOn('UPDATE ON trash'); // the last step of a restore, after the chat has been put back
  assert.throws(() => store.restore(trashId), /boom/);
  assert.deepEqual(chatHistory(db, pid), []);
  assert.equal(store.list({ kind: 'project' }).some((p) => p.id === pid), false);
  db.exec('DROP TRIGGER fail');

  store.restore(trashId);
  assert.deepEqual(chatHistory(db, pid), before);
});

test('a project deleted before the chat was kept still restores', () => {
  const { db, store, pid } = setup();
  const trashId = store.remove(pid, false);
  const row = db.prepare('SELECT payload FROM trash WHERE id = ?').get(trashId) as { payload: string };
  const { chat, ...old } = JSON.parse(row.payload);
  assert.equal(chat.length, 3);
  assert.deepEqual(Object.keys(old).sort(), ['affected', 'comments', 'entities', 'links', 'revisions']); // the earlier format
  db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(JSON.stringify(old), trashId);
  assert.equal(store.restore(trashId).id, pid);
  assert.deepEqual(chatHistory(db, pid), []);
});
