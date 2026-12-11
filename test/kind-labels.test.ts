// A checklist has one name everywhere: "Test checklist", in lists and in what Change History records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { KINDS } from '../shared/schema.ts';

test('a checklist is called a Test checklist', () => {
  assert.equal(KINDS.qa.label, 'Test checklist');
  assert.equal(KINDS.qa.plural, 'Test checklists');
});

test('deleting a checklist records "test checklist" in Change History', () => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'P' } });
  const list = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Eject' } });
  store.remove(list.id, false);
  const summaries = (store.history(project.id) as { summary: string }[]).map((h) => h.summary);
  assert.ok(summaries.some((s) => s.startsWith('Deleted test checklist "Eject"')), summaries.join('\n'));
  assert.ok(!summaries.some((s) => /qa checklist/i.test(s)), summaries.join('\n'));
});
