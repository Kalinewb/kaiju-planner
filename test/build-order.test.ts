// Build order (experimental): a feature that becomes Approved or Planned joins the end of the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { bulkImport } from '../server/bulk.ts';
import { setS } from '../server/settings.ts';
import { BUILD_ORDER_KEY } from '../server/build-order.ts';
import { mcpClient } from './mcp-client.ts';

const SENTENCE = 'Rows come in list order. If the owner has put features in build order on the Progress page, approved and planned features come in that order; when that order and Priority disagree, follow the order.';

/** A project with the features A, B and C in that order. */
function setup(on = true) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (name: string) => store.create({ kind: 'feature', project_id: pid, data: { name } }).id;
  const [a, b, c] = ['A', 'B', 'C'].map(add);
  if (on) setS(db, BUILD_ORDER_KEY, '1');
  const sort = (id: string) => (db.prepare('SELECT sort FROM entities WHERE id=?').get(id) as { sort: number }).sort;
  const order = () => store.list({ project_id: pid, kind: 'feature' }).map((e) => e.title).join('');
  return { db, store, pid, a, b, c, sort, order };
}

test('build order: approving a proposed feature puts it last', () => {
  const { store, pid, a, order, sort } = setup();
  // Sorts are counted per project and kind, so neither of these moves the end of this list.
  for (let i = 0; i < 9; i++) store.create({ kind: 'task', project_id: pid, data: { name: `T${i}` } });
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  for (let i = 0; i < 9; i++) store.create({ kind: 'feature', project_id: other, data: { name: `O${i}` } });
  assert.equal(store.approve(a).status, 'Approved');
  assert.equal(order(), 'BCA');
  assert.equal(sort(a), 4);
});

test('build order: approving several puts each one last, in the order given', () => {
  const { store, pid, a, b, order } = setup();
  assert.equal(store.approveMany(pid, [b, a]).approved, 2);
  assert.equal(order(), 'CBA');
});

test('build order: planning an approved feature that was not in the order puts it last', () => {
  const { store, a, order, sort } = setup(false);
  store.approve(a);
  store.setStatus(a, 'Idea');
  setS(store.db, BUILD_ORDER_KEY, '1');
  assert.equal(order(), 'ABC');
  store.setStatus(a, 'Planned');
  assert.equal(order(), 'BCA');
  assert.equal(sort(a), 4);
});

test('build order: a feature already Approved or Planned stays where it is', () => {
  const { store, a, b, order, sort } = setup();
  store.approve(a);
  store.approve(b);
  assert.equal(order(), 'CAB');
  const before = sort(a);
  store.setStatus(a, 'Planned');
  assert.equal(sort(a), before, 'Approved to Planned');
  store.update(a, { data: { description: 'Edited after approval.' } });
  assert.equal(store.approve(a).status, 'Planned');
  assert.equal(sort(a), before, 'approving an edit of a Planned feature');
  store.setStatus(a, 'Approved');
  assert.equal(sort(a), before, 'Planned to Approved');
  assert.equal(order(), 'CAB');
});

test('build order: approving a feature that is On hold leaves it On hold and in its place', () => {
  const { store, a, order, sort } = setup();
  store.setStatus(a, 'On hold');
  const before = sort(a);
  assert.equal(store.approve(a).status, 'On hold');
  assert.equal(sort(a), before);
  assert.equal(order(), 'ABC');
});

test('build order: an import asking for Approved is a warning and changes no place', () => {
  const { store, db, pid, a, b, c, sort } = setup();
  const report = bulkImport(store, { project_id: pid, features: [{ name: 'D', status: 'Approved' }] }, { setStatus: true });
  assert.ok(report.warnings.some((w) => /status "Approved" not set/.test(w)), report.warnings.join(' | '));
  const d = db.prepare("SELECT id, status, sort FROM entities WHERE title='D'").get() as { id: string; status: string; sort: number };
  assert.equal(d.status, 'Proposed');
  assert.equal(d.sort, 4, 'as created');
  assert.deepEqual([a, b, c].map(sort), [1, 2, 3]);
});

test('build order: a feature restored from the Trash keeps its old place, not the end', () => {
  const { store, db, a, b, order, sort } = setup();
  store.approve(b);
  store.approve(a);
  assert.equal(order(), 'CBA');
  const before = sort(b); // not the last one, so a move to the end would show
  store.remove(b, true);
  store.restore((db.prepare('SELECT id FROM trash WHERE entity_id=?').get(b) as { id: string }).id);
  assert.equal(sort(b), before);
  assert.equal(order(), 'CBA');
});

test('build order: with the setting off nothing changes any place', () => {
  const { store, db, pid, a, b, c, sort, order } = setup(false);
  const places = () => [a, b, c].map(sort);
  store.approve(a);
  assert.equal(store.approveMany(pid, [b, c]).approved, 2);
  store.setStatus(a, 'Idea');
  store.setStatus(a, 'Planned');
  store.update(a, { data: { description: 'Edited.' } });
  store.approve(a);
  store.setStatus(b, 'On hold');
  store.approve(b);
  bulkImport(store, { project_id: pid, features: [{ name: 'D', status: 'Approved' }] }, { setStatus: true });
  store.remove(a, true);
  store.restore((db.prepare('SELECT id FROM trash WHERE entity_id=?').get(a) as { id: string }).id);
  assert.deepEqual(places(), [1, 2, 3]);
  assert.equal(order(), 'ABCD');
});

test('build order: kaiju_list_items says to follow the order, and takes the same arguments as before', async (t) => {
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: 'http://127.0.0.1:1', KAIJU_TOKEN: 'kpt_unused' });
  t.after(() => { kill(); });
  const { tools } = (await call('tools/list')).result;
  const tool = tools.find((x: any) => x.name === 'kaiju_list_items');
  assert.ok(tool.description.includes(SENTENCE), tool.description);
  assert.deepEqual(tool.inputSchema, {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      kind: { type: 'string', enum: ['feature', 'task', 'phase', 'part', 'decision'] },
      status: { type: 'string', description: 'A status as the planner writes it, for example "Completed" (capitals do not matter).' },
      feature_id: { type: 'string', description: 'The id of a feature: list only the tasks of that feature.' },
      unfinished: { type: 'boolean', description: 'true leaves out Completed and Rejected items.' },
    },
    required: ['project_id'],
  });
});
