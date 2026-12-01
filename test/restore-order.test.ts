// Two deleted records that belong together can be restored in either order. Whatever cannot be reconnected yet (a
// relationship, or a "belongs to" reference) waits in the other record's trash entry, and never replaces a newer choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, name: string, data: Record<string, string> = {}) => store.create({ kind, project_id: pid, data: { name, ...data } }).id;
  const ref = (id: string, key: string) => store.get(id).data[key] ?? '';
  const del = (id: string) => store.remove(id, true);
  const link = (from_id: string, to_id: string) => store.addLink({ project_id: pid, from_id, to_id, type: 'depends_on', note: 'needs it first' });
  return { db, store, pid, add, ref, del, link };
}

for (const end of ['from', 'to'] as const) {
  test(`a relationship survives restoring the record at its "${end}" end first`, () => {
    const { store, pid, add, del, link } = setup();
    const a = add('feature', 'A'); const b = add('feature', 'B');
    if (end === 'from') link(a, b); else link(b, a);
    const links = store.links(pid);

    const ta = del(a); const tb = del(b);
    store.restore(ta);
    assert.deepEqual(store.links(pid), [], 'nothing points at a record that is still in the trash');
    store.restore(tb);
    assert.deepEqual(store.links(pid), links);
  });
}

test('references saved with a deleted record come back when what they point at is restored later', () => {
  const { store, add, ref, del } = setup();
  const part = add('part', 'Plugin'); const feature = add('feature', 'Login');
  const task = add('task', 'Build it', { part_id: part, feature_id: feature });

  const tt = del(task); const tp = del(part); const tf = del(feature);
  store.restore(tt);
  assert.equal(ref(task, 'part_id'), '');
  assert.equal(ref(task, 'feature_id'), '');
  store.restore(tp);
  assert.equal(ref(task, 'part_id'), part);
  assert.equal(ref(task, 'feature_id'), '');
  store.restore(tf);
  assert.equal(ref(task, 'feature_id'), feature);
});

for (const [key, kind] of [['part_id', 'part'], ['feature_id', 'feature']] as const) {
  test(`${key}: restoring the target while the record that used it is still in the trash keeps the connection`, () => {
    const { store, add, ref, del } = setup();
    const target = add(kind, 'Target'); const task = add('task', 'Build it', { [key]: target });

    const tTarget = del(target); const tTask = del(task);
    store.restore(tTarget);
    store.restore(tTask);
    assert.equal(ref(task, key), target);
  });
}

test('a connection keeps waiting when the first record is deleted again, or the target is', () => {
  const { store, pid, add, ref, del, link } = setup();
  const part = add('part', 'Plugin'); const a = add('feature', 'A', { part_id: part }); const b = add('feature', 'B');
  link(a, b);
  const links = store.links(pid);

  // the relationship: A comes back without B, goes again, then B comes back before A
  const ta = del(a); const tb = del(b);
  store.restore(ta);
  const taAgain = del(a);
  store.restore(tb);
  assert.deepEqual(store.links(pid), []);
  store.restore(taAgain);
  assert.deepEqual(store.links(pid), links);

  // the reference: the component is deleted again before the feature that used it returns
  const tp = del(part); const tUser = del(a);
  store.restore(tp);
  const tpAgain = del(part);
  store.restore(tUser);
  assert.equal(ref(a, 'part_id'), '');
  store.restore(tpAgain);
  assert.equal(ref(a, 'part_id'), part);
});

test('a value chosen since is never replaced, and a field cleared since stays empty', () => {
  const { store, add, ref, del } = setup();
  const old = add('part', 'Old'); const chosen = add('part', 'Chosen');
  const kept = add('feature', 'Kept', { part_id: old }); const cleared = add('feature', 'Cleared', { part_id: old });
  const waited = add('feature', 'Waited', { part_id: old });

  const tw = del(waited); const to = del(old);
  store.restore(tw);
  for (const id of [kept, cleared, waited]) store.update(id, { data: { part_id: chosen } });
  store.update(cleared, { data: { part_id: '' } });
  store.restore(to);
  assert.equal(ref(kept, 'part_id'), chosen);
  assert.equal(ref(cleared, 'part_id'), '');
  assert.equal(ref(waited, 'part_id'), chosen);
});

test('saving a record with its reference still empty does not stop it being reconnected', () => {
  const { store, add, ref, del } = setup();
  const part = add('part', 'Plugin'); const feature = add('feature', 'Login', { part_id: part });

  const tp = del(part);
  store.update(feature, { data: { name: 'Sign in', part_id: '' } }); // the app's editor sends every field
  store.restore(tp);
  assert.equal(ref(feature, 'part_id'), part);
});

test('a newer value that is in the trash itself wins over an older one', () => {
  const { store, add, ref, del } = setup();
  const old = add('part', 'Old'); const newer = add('part', 'Newer'); const feature = add('feature', 'Login', { part_id: old });

  const to = del(old);
  // as left by an earlier version, which did not forget the old connection when a new component was chosen
  store.db.prepare("UPDATE entities SET data = json_set(data, '$.part_id', ?) WHERE id = ?").run(newer, feature);
  const tf = del(feature); const tn = del(newer);
  store.restore(to);
  store.restore(tf);
  assert.equal(ref(feature, 'part_id'), '');
  store.restore(tn);
  assert.equal(ref(feature, 'part_id'), newer);
});

test('a newer value that is still in the trash wins even when the older one comes back first', () => {
  const { store, add, ref, del } = setup();
  const old = add('part', 'Old'); const newer = add('part', 'Newer'); const feature = add('feature', 'Login', { part_id: old });

  const to = del(old);
  // as left by an earlier version, which did not forget the old connection when a new component was chosen
  store.db.prepare("UPDATE entities SET data = json_set(data, '$.part_id', ?) WHERE id = ?").run(newer, feature);
  const tf = del(feature); const tn = del(newer);
  store.restore(tf);
  store.restore(to);
  assert.equal(ref(feature, 'part_id'), '');
  store.restore(tn);
  assert.equal(ref(feature, 'part_id'), newer);
});

test('reconnecting never puts a component inside itself', () => {
  const { store, add, ref, del } = setup();
  const top = add('part', 'Top'); const middle = add('part', 'Middle', { parent_id: top }); const child = add('part', 'Child', { parent_id: middle });

  const tm = del(middle);
  store.update(top, { data: { parent_id: child } }); // Child no longer lives anywhere, so this is allowed
  store.restore(tm);
  assert.equal(ref(middle, 'parent_id'), top);
  assert.equal(ref(top, 'parent_id'), child);
  assert.equal(ref(child, 'parent_id'), '', 'Child → Middle → Top → Child would be a loop');
});

test('undoing a delete reattaches components even in a tree deeper than the nesting limit', () => {
  const { store, add, ref, del } = setup();
  let deepest = add('part', 'A1');
  for (let i = 2; i <= 11; i++) deepest = add('part', `A${i}`, { parent_id: deepest });
  const b1 = add('part', 'B1'); const b2 = add('part', 'B2', { parent_id: b1 }); const b3 = add('part', 'B3', { parent_id: b2 });
  store.update(b1, { data: { parent_id: deepest } }); // moving a subtree is allowed to take what is inside it past the limit

  store.restore(del(b2));
  assert.equal(ref(b2, 'parent_id'), b1);
  assert.equal(ref(b3, 'parent_id'), b2);
});

test('restoring still works when the other record was deleted for good', () => {
  const { store, pid, add, ref, del, link } = setup();
  const part = add('part', 'Plugin'); const a = add('feature', 'A', { part_id: part }); const b = add('feature', 'B');
  link(a, b);

  const ta = del(a); const tb = del(b); const tp = del(part);
  store.purgeTrash(tb); store.purgeTrash(tp);
  store.restore(ta);
  assert.equal(ref(a, 'part_id'), '');
  assert.deepEqual(store.links(pid), []);
  assert.deepEqual(store.trash(), []);
});

test('trash entries written before assistant chats were kept still restore, in either order', () => {
  const { db, store, pid, add, ref, del, link } = setup();
  const part = add('part', 'Plugin'); const a = add('feature', 'A', { part_id: part }); const b = add('feature', 'B');
  link(a, b);
  const links = store.links(pid);

  const ta = del(a); const tb = del(b); const tp = del(part);
  for (const row of db.prepare('SELECT id, payload FROM trash').all() as { id: string; payload: string }[]) {
    const { chat, ...old } = JSON.parse(row.payload);
    db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(JSON.stringify(old), row.id);
  }
  store.restore(ta); store.restore(tb); store.restore(tp);
  assert.deepEqual(store.links(pid), links);
  assert.equal(ref(a, 'part_id'), part);
});
