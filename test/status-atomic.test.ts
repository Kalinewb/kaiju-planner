// An approval or a status change is saved completely or not at all: if a later write fails, the record,
// its earlier version, the history and the reason comment all stay as they were, also inside bulk approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const feature = (name: string) => store.create({ kind: 'feature', project_id: pid, data: { name } });
  // Makes one table refuse new rows (optionally only those where `when` is true), so a later write fails part way.
  const breakTable = (table: string, when = '1') => db.exec(`CREATE TRIGGER broken_${table} BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  const repair = (table: string) => db.exec(`DROP TRIGGER broken_${table}`);
  const count = (sql: string, ...args: string[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  // Everything one record's save touches, as plain data, to compare before and after.
  const snapshot = (id: string) => ({
    entity: db.prepare('SELECT * FROM entities WHERE id = ?').get(id),
    history: db.prepare('SELECT id, action FROM history WHERE entity_id = ? ORDER BY id').all(id),
    revisions: db.prepare('SELECT id FROM revisions WHERE entity_id = ? ORDER BY id').all(id),
    comments: db.prepare('SELECT id FROM comments WHERE entity_id = ? ORDER BY id').all(id),
  });
  return { db, store, pid, feature, breakTable, repair, count, snapshot };
}

test('a first approval whose history line cannot be written changes nothing', () => {
  const { store, feature, breakTable, repair, snapshot } = setup();
  const f = feature('Login page');
  const before = snapshot(f.id);
  breakTable('history', `NEW.action = 'approved'`);
  assert.throws(() => store.approve(f.id), /forced failure/);
  assert.deepEqual(snapshot(f.id), before);
  assert.equal(store.get(f.id).approved, null);
  repair('history');
  assert.equal(store.approve(f.id).status, 'Approved'); // not left stuck half way
});

test('a second approval keeps the earlier version only if the approval itself is saved', () => {
  const { store, feature, breakTable, repair, snapshot } = setup();
  const f = feature('Login page');
  store.approve(f.id);
  store.update(f.id, { data: { notes: 'A change after approval' } });
  const before = snapshot(f.id);
  breakTable('history', `NEW.action = 'approved'`);
  assert.throws(() => store.approve(f.id), /forced failure/);
  assert.deepEqual(snapshot(f.id), before); // no stray earlier version, the old approval is still the current one
  assert.equal(store.revisions(f.id).length, 0);
  repair('history');
  store.approve(f.id);
  assert.equal(store.revisions(f.id).length, 1);
});

test('an approval whose update fails leaves no earlier version behind', () => {
  const { db, store, feature, snapshot } = setup();
  const f = feature('Login page');
  store.approve(f.id);
  store.update(f.id, { data: { notes: 'Edited' } });
  const before = snapshot(f.id);
  db.exec(`CREATE TRIGGER broken_update BEFORE UPDATE OF approved ON entities BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  assert.throws(() => store.approve(f.id), /forced failure/);
  assert.deepEqual(snapshot(f.id), before);
});

test('a status change whose history line cannot be written changes nothing', () => {
  const { store, pid, breakTable, repair, snapshot } = setup();
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Crash on save' } });
  const next = ['Open', 'In progress', 'Fixed (needs retest)'].find((s) => s !== issue.status)!;
  const before = snapshot(issue.id);
  breakTable('history', `NEW.action = 'status'`);
  assert.throws(() => store.setStatus(issue.id, next), /forced failure/);
  assert.deepEqual(snapshot(issue.id), before);
  repair('history');
  assert.equal(store.setStatus(issue.id, next).status, next);
});

test('a status change whose reason comment cannot be written changes nothing, not even the history', () => {
  const { store, pid, breakTable, repair, snapshot } = setup();
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Crash on save' } });
  const next = ['Open', 'In progress', 'Fixed (needs retest)'].find((s) => s !== issue.status)!;
  const before = snapshot(issue.id);
  breakTable('comments');
  assert.throws(() => store.setStatus(issue.id, next, false, 'Claude Code', 'Fixed in commit abc123'), /forced failure/);
  assert.deepEqual(snapshot(issue.id), before);
  assert.equal(store.get(issue.id).status, issue.status);
  repair('comments');
  store.setStatus(issue.id, next, false, 'Claude Code', 'Fixed in commit abc123');
  const after = snapshot(issue.id);
  assert.equal(after.comments.length, 1); assert.equal(after.history.length, before.history.length + 2); // the status line and the comment line
});

test('bulk approval is all or nothing when one item fails', () => {
  const { store, pid, feature, breakTable, repair, snapshot } = setup();
  const [a, b, c] = [feature('One'), feature('Two'), feature('Three')];
  const before = [a, b, c].map((x) => snapshot(x.id));
  // Fails only for the second one, after the first was approved inside the same bulk step
  breakTable('history', `NEW.action = 'approved' AND NEW.entity_id = '${b.id}'`);
  assert.throws(() => store.approveMany(pid, [a.id, b.id, c.id]), /forced failure/);
  assert.deepEqual([a, b, c].map((x) => snapshot(x.id)), before);
  repair('history');
  assert.equal(store.approveMany(pid, [a.id, b.id, c.id]).approved, 3); // the database is not left inside a half-open step
});

test('inside a bigger step, a failed approval undoes only itself and the step goes on', () => {
  const { db, store, feature, breakTable, repair, snapshot } = setup();
  const [a, b] = [feature('One'), feature('Two')];
  const beforeB = snapshot(b.id);
  db.exec('BEGIN');
  store.approve(a.id);
  breakTable('history', `NEW.entity_id = '${b.id}'`);
  assert.throws(() => store.approve(b.id), /forced failure/);
  repair('history');
  db.exec('COMMIT');
  assert.ok(store.get(a.id).approved); assert.equal(store.get(a.id).status, 'Approved');
  assert.deepEqual(snapshot(b.id), beforeB);
});

test('inside a bigger step, a failed status change undoes only itself', () => {
  const { db, store, pid, breakTable, repair, snapshot } = setup();
  const [x, y] = [store.create({ kind: 'issue', project_id: pid, data: { name: 'X' } }), store.create({ kind: 'issue', project_id: pid, data: { name: 'Y' } })];
  const next = ['Open', 'In progress'].find((s) => s !== x.status)!;
  const beforeY = snapshot(y.id);
  db.exec('BEGIN');
  store.setStatus(x.id, next);
  breakTable('comments');
  assert.throws(() => store.setStatus(y.id, next, false, 'You', 'Because'), /forced failure/);
  repair('comments');
  db.exec('COMMIT');
  assert.equal(store.get(x.id).status, next);
  assert.deepEqual(snapshot(y.id), beforeY);
});
