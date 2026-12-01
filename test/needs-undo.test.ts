// Undo after saying no on "Needs you" must never claim, silently, that everything came back when it did not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runUndos, undoProblem } from '../shared/needsPage.ts';
import { ApiError, api } from '../web/src/api.ts';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

const ran: string[] = [];
const undo = (title: string, error?: unknown) => ({ title, run: async () => { ran.push(title); if (error) throw error; } });

test('needs undo: when every undo works, nothing is reported', async () => {
  ran.length = 0;
  assert.deepEqual(await runUndos([undo('A'), undo('B')]), []);
  assert.deepEqual(ran, ['A', 'B']);
  assert.deepEqual(await runUndos([]), []);
  assert.equal(undoProblem([], []), '');
});

test('needs undo: an item that was already restored is not a failure', async () => {
  assert.deepEqual(await runUndos([undo('A', new ApiError(409, { error: 'That item was already restored.' }))]), []);
});

test('needs undo: the real answer to a second restore counts as success', async (t) => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' } });
  const trashId = store.remove(part.id, false);
  store.restore(trashId);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    try { return new Response(JSON.stringify(store.restore(trashId))); }
    catch (x) { return new Response(JSON.stringify({ error: (x as Error).message }), { status: (x as { status: number }).status }); }
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  assert.deepEqual(await runUndos([{ title: 'Core', run: () => api.restore(trashId) }]), []);
});

test('needs undo: network errors, server errors and refusals are reported by title, and the rest still run', async () => {
  ran.length = 0;
  const failed = await runUndos([
    undo('Offline', new ApiError(0, { error: "Can't reach your planner right now." })),
    undo('Fine'),
    undo('Broken', new ApiError(500, { error: 'Something went wrong.' })),
    undo('Other 409', new ApiError(409, { error: 'Its project was deleted too. Restore the project first.' })),
    undo('Refused', new ApiError(409, { error: 'A feature cannot be "Planned" until you have approved it.' })),
    undo('Thrown', new TypeError('fetch failed')),
    undo('Last'),
  ]);
  assert.deepEqual(failed, ['Offline', 'Broken', 'Other 409', 'Refused', 'Thrown']);
  assert.deepEqual(ran, ['Offline', 'Fine', 'Broken', 'Other 409', 'Refused', 'Thrown', 'Last']);
});

test('needs undo: the message names the items and says where to put them back', () => {
  assert.equal(undoProblem(['X'], []), 'Could not bring back "X". Check your connection, then restore it from the Trash.');
  assert.equal(undoProblem(['X', 'Y'], []), 'Could not bring back "X" and "Y". Check your connection, then restore them from the Trash.');
  // A feature is only marked Rejected, so sending the person to the Trash would mislead.
  assert.equal(undoProblem([], ['F']), 'Could not bring back "F". Check your connection, then open it in Features and change the status back from Rejected.');
  assert.equal(undoProblem(['X', 'Y'], ['F']), 'Could not bring back "X", "Y" and "F". Check your connection, then restore "X" and "Y" from the Trash, and open "F" in Features and change the status back from Rejected.');
});

test('needs undo: the screen uses the helper and swallows nothing', () => {
  const src = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /catch \{ \/\* already restored \*\/ \}/);
  assert.match(src, /undoProblem\(await runUndos\(/);
  assert.match(src, /run: \(\) => undoNo\(undo\)/);
  assert.match(src, /att\.reload\(\);\n    if \(problem\) toast\(problem, \{ tone: 'bad'/);
});
