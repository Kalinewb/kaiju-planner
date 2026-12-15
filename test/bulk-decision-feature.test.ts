// A bulk import takes no feature for a decision. Since a decision can be about an idea (feature_id, a hidden field), a
// "feature" sent with one must still be ignored: the decision is saved, and it is not linked to anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { bulkImport } from '../server/bulk.ts';
import { buildBrief } from '../shared/brief.ts';

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
  const map = store.create({ kind: 'feature', project_id: pid, data: { name: 'Shade map' } }).id;
  const decisions = () => store.list({ project_id: pid, kind: 'decision' });
  const brief = () => {
    const all = store.list({ project_id: pid }); const of = (kind: string) => all.filter((e) => e.kind === kind);
    return buildBrief({ project: store.get(pid), target: store.get(map), parts: of('part'), features: of('feature'), tasks: of('task'), decisions: of('decision'), links: [] });
  };
  return { store, pid, map, decisions, brief };
}

for (const [what, feature] of [['an unknown', 'A name that is not there'], ['a known', 'Shade map']] as const) {
  for (const dry_run of [true, false]) {
    test(`a decision sent with ${what} feature is ${dry_run ? 'previewed' : 'created'} as one sent without it`, () => {
      const send = (extra: object) => {
        const s = setup();
        const r = bulkImport(s.store, { project_id: s.pid, decisions: [{ name: 'Where', question: 'Phone or computer?', ...extra }] }, { dry_run });
        return { report: { ...r, project_id: '', created: r.created.map((c) => ({ ...c, id: !!c.id })) }, saved: s.decisions().map((d) => d.data), questions: s.brief().questions };
      };
      const got = send({ feature });
      assert.deepEqual(got.report.created, [{ kind: 'decision', title: 'Where', id: !dry_run }]);
      assert.deepEqual(got.report.skipped, []); assert.deepEqual(got.report.warnings, []);
      assert.ok(got.saved.every((d) => !d.feature_id));
      assert.ok(!got.questions.some((q) => q.includes('Where')), 'it does not become an open question of that feature');
      assert.deepEqual(got, send({}));
    });
  }
}

test('a feature id sent with a decision is still named as a field the import does not take', () => {
  const { store, pid, map, decisions } = setup();
  const r = bulkImport(store, { project_id: pid, decisions: [{ name: 'Where', feature_id: map }] });
  assert.deepEqual(r.warnings, ['decisions[0]: ignored unknown or protected field "feature_id"']);
  assert.equal(decisions().length, 1); assert.ok(!decisions()[0].data.feature_id);
});

test('tasks and issues still find their feature by name, and an unknown name is still skipped', () => {
  const { store, pid, map } = setup();
  const r = bulkImport(store, { project_id: pid, tasks: [{ name: 'Draw it', feature: 'shade map' }, { name: 'Lost', feature: 'Nope' }], issues: [{ name: 'Too dark', feature: 'Shade map' }] });
  assert.deepEqual(r.skipped, [{ kind: 'task', title: 'Lost', reason: 'feature "Nope" was not found. Import it first or fix the name.' }]);
  for (const kind of ['task', 'issue']) assert.deepEqual(store.list({ project_id: pid, kind }).map((e) => e.data.feature_id), [map], kind);
});
