// Restoring from the trash brings back everything the deletion took: the records with their approved text and
// parent references, the approval history (revisions), the comments and the relationships.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
  /** Everything stored, as it is in the database. Only updated_at is left out: a restore is allowed to move it. */
  const everything = () => ({
    entities: rows('entities').map(({ updated_at, ...r }) => r),
    revisions: rows('revisions'),
    comments: rows('comments'),
    links: rows('links'),
  });
  const add = (kind: string, project_id: string | null, data: Record<string, string>) => store.create({ kind, project_id, data });
  /** Approves once per wording, then edits again, so the approved text differs from both the history and the current text. */
  const approveInTurn = (id: string, ...wordings: string[]) => {
    for (const description of wordings) { store.update(id, { data: { description } }); store.approve(id); }
    store.update(id, { data: { description: 'edited, not approved yet' } });
  };
  return { db, store, everything, add, approveInTurn };
}

test('a deleted feature comes back with its approval history, comments, relationships and the task that pointed at it', () => {
  const { store, everything, add, approveInTurn } = setup();
  const pid = add('project', null, { name: 'P' }).id;
  const feature = add('feature', pid, { name: 'Login' }).id;
  const other = add('feature', pid, { name: 'Search' }).id;
  approveInTurn(feature, 'first wording', 'second wording', 'third wording');
  const task = add('task', pid, { name: 'Build the form', feature_id: feature }).id;
  store.addComment(feature, 'Looks good');
  store.addComment(feature, 'One more thought', 'Claude Code');
  // one relationship in each direction
  store.addLink({ project_id: pid, from_id: feature, to_id: other, type: 'depends_on', note: 'needs it first' });
  store.addLink({ project_id: pid, from_id: other, to_id: feature, type: 'related', source: 'ai' });

  const before = everything();
  const record = store.get(feature); const revisions = store.revisions(feature); const comments = store.comments(feature); const links = store.links(pid);
  assert.equal(revisions.length, 2);
  assert.equal(comments.length, 2);
  assert.equal(links.length, 2);
  assert.equal(record.approved?.description, 'third wording');
  assert.equal(store.get(task).data.feature_id, feature);

  const trashId = store.remove(feature, true);
  assert.throws(() => store.get(feature), /That record was not found/);
  assert.deepEqual(store.revisions(feature), []);
  assert.deepEqual(store.comments(feature), []);
  assert.deepEqual(store.links(pid), []);
  assert.equal(store.get(task).data.feature_id, '');

  store.restore(trashId);
  assert.deepEqual(store.revisions(feature), revisions);
  assert.deepEqual(store.comments(feature), comments);
  assert.deepEqual(store.links(pid), links);
  assert.deepEqual({ ...store.get(feature), updated_at: record.updated_at }, record);
  assert.equal(store.get(task).data.feature_id, feature);
  assert.deepEqual(everything(), before);
});

test('a deleted project comes back with every record, revision, comment and relationship', () => {
  const { store, everything, add, approveInTurn } = setup();
  // another project, which deleting and restoring this one must leave alone
  const otherProject = add('project', null, { name: 'Other' }).id;
  approveInTurn(otherProject, 'other first', 'other second');
  store.addComment(otherProject, 'stays where it is');

  const pid = add('project', null, { name: 'P' }).id;
  const part = add('part', pid, { name: 'Plugin' }).id;
  const child = add('part', pid, { name: 'Addon', parent_id: part }).id;
  const feature = add('feature', pid, { name: 'Login', part_id: child }).id;
  const second = add('feature', pid, { name: 'Search', part_id: part }).id;
  approveInTurn(pid, 'project first', 'project second');
  approveInTurn(feature, 'feature first', 'feature second', 'feature third');
  const task = add('task', pid, { name: 'Build the form', feature_id: feature, part_id: child }).id;
  store.addComment(pid, 'On the project');
  store.addComment(part, 'On the component');
  store.addComment(feature, 'On the feature');
  store.addComment(task, 'On the task', 'Claude Code');
  store.addLink({ project_id: pid, from_id: feature, to_id: second, type: 'depends_on', note: 'needs it first' });
  store.addLink({ project_id: pid, from_id: second, to_id: part, type: 'related', source: 'ai' });

  const ids = [pid, part, child, feature, second, task];
  const history = () => Object.fromEntries(ids.map((id) => [id, store.revisions(id)]));
  const threads = () => Object.fromEntries(ids.map((id) => [id, store.comments(id)]));
  const records = () => store.list({ project_id: pid }).map(({ updated_at, ...r }) => r);

  const before = everything();
  const revisions = history(); const comments = threads(); const links = store.links(pid); const inside = records();
  const { updated_at, ...project } = store.get(pid);
  assert.equal(inside.length, 5);
  assert.equal(revisions[pid].length, 1);
  assert.equal(revisions[feature].length, 2);
  for (const id of [pid, part, feature, task]) assert.equal(comments[id].length, 1);
  assert.equal(links.length, 2);
  assert.equal(project.approved?.description, 'project second');
  assert.equal(store.get(feature).approved?.description, 'feature third');
  assert.equal(store.get(child).data.parent_id, part);
  assert.equal(store.get(feature).data.part_id, child);
  assert.equal(store.get(task).data.feature_id, feature);
  assert.equal(store.get(task).data.part_id, child);

  const trashId = store.remove(pid, false);
  assert.throws(() => store.get(pid), /That record was not found/);
  assert.deepEqual(records(), []);
  for (const id of ids) { assert.deepEqual(store.revisions(id), []); assert.deepEqual(store.comments(id), []); }
  assert.deepEqual(store.links(pid), []);

  store.restore(trashId);
  const { updated_at: _moved, ...back } = store.get(pid);
  assert.deepEqual(back, project);
  assert.deepEqual(records(), inside);
  assert.deepEqual(history(), revisions);
  assert.deepEqual(threads(), comments);
  assert.deepEqual(store.links(pid), links);
  assert.deepEqual(everything(), before);
});
