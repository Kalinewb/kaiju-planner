// Undo after "No" on a feature puts back the status it had, also Completed, and the message names what was said no to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { featureUndo, runUndos, saidNoMessage } from '../shared/needsPage.ts';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

/** An approved feature with the given status, said no to the way Needs you does it. */
function sayNo(status: string) {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Login' } }).id;
  store.approve(id);
  store.setStatus(id, status, true);
  const before = store.get(id);
  const setStatus = (i: string, s: string, confirmed: boolean) => store.setStatus(i, s, confirmed);
  store.setStatus(id, 'Rejected');
  return { store, id, undo: featureUndo(setStatus, before) };
}

for (const status of ['Completed', 'Approved', 'Proposed']) {
  test(`needs undo: a feature said no to while ${status} is ${status} again after Undo`, async () => {
    const { store, id, undo } = sayNo(status);
    assert.equal(store.get(id).status, 'Rejected');
    assert.equal(undo.title, 'Login');
    assert.deepEqual(await runUndos([undo]), []);
    assert.equal(store.get(id).status, status);
  });
}

test('needs undo: only a return to Completed is sent as confirmed', async () => {
  const sent: [string, boolean][] = [];
  const setStatus = (_: string, s: string, confirmed: boolean) => { sent.push([s, confirmed]); };
  await runUndos(['Completed', 'Approved', 'Proposed'].map((status) => featureUndo(setStatus, { id: 'x', title: '', status })));
  assert.deepEqual(sent, [['Completed', true], ['Approved', false], ['Proposed', false]]);
});

test('needs undo: a feature without a name is called Untitled', () => {
  assert.equal(featureUndo(() => {}, { id: 'x', title: '', status: 'Approved' }).title, 'Untitled');
});

test('needs undo: the message names what was said no to, not what was asked first', () => {
  // "First" failed, so only "Second" is in the list of things that can be undone.
  assert.equal(saidNoMessage(['Second']), 'Said no to "Second"');
  assert.equal(saidNoMessage(['Second', 'Third']), 'Said no to 2 items');
});

test('needs undo: the screen uses both rules', () => {
  const src = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(src, /featureUndo\(api\.setStatus, d\)/);
  assert.match(src, /saidNoMessage\(undo\.map\(\(u\) => u\.title\)\)/);
});
