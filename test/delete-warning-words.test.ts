// K-465: the "These records use it" list names each record as what it is ("Issue: Key is stiff"), never by the form
// label it was found through, and says which components move to the top level. One list serves both Delete warnings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { referenceLine } from '../web/src/delete-list.ts';

const source = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('each record is named by its kind and title', () => {
  assert.equal(referenceLine({ kind: 'issue', title: 'Key is stiff', field: 'Which component?' }), 'Issue: Key is stiff');
  assert.equal(referenceLine({ kind: 'feature', title: 'Login', field: 'Related feature' }), 'Feature: Login');
  assert.equal(referenceLine({ kind: 'task', title: 'Turn the key', field: 'Component it belongs to' }), 'Task: Turn the key');
  assert.equal(referenceLine({ kind: 'shot', title: 'Gate open', field: 'Issue it shows' }), 'Screenshot: Gate open');
});

test('a component inside the deleted one says it moves to the top level', () => {
  assert.equal(referenceLine({ kind: 'part', title: 'Hinge', field: 'Lives inside' }), 'Component: Hinge (moves to the top level)');
  // another component field is only a connection that is lost
  assert.equal(referenceLine({ kind: 'feature', title: 'Login', field: 'Component it belongs to' }), 'Feature: Login');
});

test('a record without a title or a known kind still reads plainly', () => {
  assert.equal(referenceLine({ kind: 'issue', title: '', field: 'Which component?' }), 'Issue: Untitled');
  assert.equal(referenceLine({ title: 'Odd one', field: 'Whatever' }), 'Record: Odd one');
  assert.equal(referenceLine({ kind: 'nothing-like-this', title: 'Odd one', field: 'Whatever' }), 'Record: Odd one');
});

test('the lines come out right for what the server really lists', () => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: 'part' | 'issue' | 'task' | 'feature', data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const lock = make('part', { name: 'Lock' });
  make('part', { name: 'Latch', parent_id: lock.id });
  make('issue', { name: 'Key is stiff', part_id: lock.id });
  make('task', { name: 'Turn the key', part_id: lock.id });
  const lines = store.referencedBy(lock.id).map(referenceLine).sort();
  assert.deepEqual(lines, ['Component: Latch (moves to the top level)', 'Issue: Key is stiff', 'Task: Turn the key']);
  for (const line of lines) assert.ok(!/\((Which component|Lives inside|Component it belongs to)\??\)/.test(line), line);
});

test('both Delete warnings use the one shared list, not a copy of their own', () => {
  for (const file of ['EntityEditor.tsx', 'structure.tsx']) {
    const text = source(file);
    assert.match(text, /<UsedByList references=\{/, file);
    assert.ok(!text.includes('({r.field})'), `${file} still shows the form label`);
  }
  assert.match(source('delete-list.tsx'), /referenceLine\(r\)/);
});
