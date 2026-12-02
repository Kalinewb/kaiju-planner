// A record edit is saved completely or not at all: if a later write fails, the record, the Trash entries that
// were waiting to give back an old value and the history all stay as they were, also inside a bigger step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = (name: string) => store.create({ kind: 'part', project_id: pid, data: { name } });
  // A phase that belongs to part A; A is deleted (the phase's reference is cleared and waits in A's Trash entry),
  // then the phase can be pointed at part B, which makes the waiting value obsolete.
  const a = part('A'); const b = part('B');
  const phase = store.create({ kind: 'phase', project_id: pid, data: { name: 'Phase 1', part_id: a.id } });
  const trashId = store.remove(a.id, true);
  const waiting = () => (db.prepare('SELECT payload FROM trash WHERE id = ?').get(trashId) as { payload: string }).payload;
  const breakTable = (table: string, when = '1') => db.exec(`CREATE TRIGGER broken_${table} BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  const repair = (table: string) => db.exec(`DROP TRIGGER broken_${table}`);
  const snapshot = () => ({
    entity: db.prepare('SELECT * FROM entities WHERE id = ?').get(phase.id),
    trash: db.prepare('SELECT * FROM trash ORDER BY id').all(),
    history: db.prepare('SELECT id, action FROM history ORDER BY id').all(),
  });
  return { db, store, phase, b, waiting, breakTable, repair, snapshot };
}

test('the setup puts the old part value in the Trash entry and clears it on the phase', () => {
  const { store, phase, waiting } = setup();
  assert.equal(store.get(phase.id).data.part_id ?? '', '');
  assert.match(waiting(), /"key":"part_id"/);
});

test('an edit whose history line cannot be written changes neither the record nor the Trash entry', () => {
  const { store, phase, b, waiting, breakTable, repair, snapshot } = setup();
  const before = snapshot(); const waitingBefore = waiting();
  breakTable('history', `NEW.action = 'edited'`);
  assert.throws(() => store.update(phase.id, { data: { part_id: b.id, description: 'Changed' } }), /forced failure/);
  assert.deepEqual(snapshot(), before);
  assert.equal(waiting(), waitingBefore);
  assert.equal(store.get(phase.id).data.part_id ?? '', '');
  repair('history');
  store.update(phase.id, { data: { part_id: b.id, description: 'Changed' } }); // not left stuck half way
  assert.equal(store.get(phase.id).data.part_id, b.id);
  assert.doesNotMatch(waiting(), /"key":"part_id"/);
});

test('an edit whose Trash rewrite fails leaves the record as it was', () => {
  const { db, store, phase, b, waiting, snapshot } = setup();
  const before = snapshot(); const waitingBefore = waiting();
  db.exec(`CREATE TRIGGER broken_trash BEFORE UPDATE ON trash BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  assert.throws(() => store.update(phase.id, { data: { part_id: b.id } }), /forced failure/);
  assert.deepEqual(snapshot(), before);
  assert.equal(waiting(), waitingBefore);
});

test('a plain edit that cannot be logged is not saved either', () => {
  const { store, phase, breakTable, snapshot } = setup();
  const before = snapshot();
  breakTable('history');
  assert.throws(() => store.update(phase.id, { data: { description: 'Only a description' } }), /forced failure/);
  assert.deepEqual(snapshot(), before);
});

test('inside a bigger step, a failed edit undoes only itself and the step goes on', () => {
  const { db, store, phase, b, breakTable, repair, snapshot } = setup();
  const other = store.create({ kind: 'part', project_id: phase.project_id!, data: { name: 'Other' } });
  db.exec('BEGIN');
  store.update(other.id, { data: { description: 'Kept' } });
  const before = snapshot(); // includes the step's earlier edit and its history line
  breakTable('history', `NEW.entity_id = '${phase.id}'`);
  assert.throws(() => store.update(phase.id, { data: { part_id: b.id } }), /forced failure/);
  repair('history');
  db.exec('COMMIT');
  assert.equal(store.get(other.id).data.description, 'Kept');
  assert.deepEqual(snapshot(), before);
});
