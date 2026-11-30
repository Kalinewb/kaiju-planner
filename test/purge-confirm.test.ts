import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connection } from '../web/src/connection.ts';
import { deleteForGood, failureMessage, question } from '../web/src/purge-confirm.ts';
import type { Question } from '../web/src/purge-confirm.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; connection.report(true); });

const item = { id: 't1', kind: 'feature', title: 'Dark mode' };

/** A Trash page that records what it was told, and a server that records what it was asked. */
function setup(reply: () => Response = () => new Response('{"ok":true}')) {
  const sent: string[] = [];
  globalThis.fetch = async (url, init) => { sent.push(`${init?.method} ${url}`); return reply(); };
  const seen = { question: null as Question | null, failure: '', reloads: 0 };
  const flow = deleteForGood({ ask: (q) => { seen.question = q; }, fail: (m) => { seen.failure = m; }, reload: () => { seen.reloads++; } });
  return { flow, sent, seen };
}

test('delete for good: asking names the item and deletes nothing', () => {
  const { flow, sent, seen } = setup();
  flow.ask(item);
  assert.deepEqual(sent, []);
  assert.equal(seen.question?.title, 'Delete for good?');
  assert.equal(seen.question?.body, 'The feature "Dark mode" will be deleted for good. It cannot be restored.');
  assert.equal(seen.question?.confirmLabel, 'Delete for good');
});

test('empty trash: asking deletes nothing', () => {
  const { flow, sent, seen } = setup();
  flow.ask('everything');
  assert.deepEqual(sent, []);
  assert.match(seen.question!.body, /cannot be restored/);
});

test('delete for good: cancel closes the question and nothing is ever deleted', async () => {
  for (const what of [item, 'everything'] as const) {
    const { flow, sent, seen } = setup();
    flow.ask(what);
    flow.cancel();
    await flow.confirm();
    assert.equal(seen.question, null);
    assert.deepEqual(sent, []);
  }
});

test('delete for good: confirming without a question does nothing', async () => {
  const { flow, sent } = setup();
  await flow.confirm();
  assert.deepEqual(sent, []);
});

test('delete for good: confirming deletes only the item asked about, once', async () => {
  const { flow, sent, seen } = setup();
  flow.ask({ ...item, id: 'other' });
  flow.cancel();
  flow.ask(item);
  await Promise.all([flow.confirm(), flow.confirm()]);
  assert.deepEqual(sent, ['DELETE /api/trash/t1']);
  assert.deepEqual(seen, { question: null, failure: '', reloads: 1 });
});

test('empty trash: confirming empties it once', async () => {
  const { flow, sent, seen } = setup();
  flow.ask('everything');
  await flow.confirm();
  assert.deepEqual(sent, ['POST /api/trash/empty']);
  assert.equal(seen.failure, '');
});

test('delete for good: a failure is explained and the list is read again', async () => {
  for (const [what, says] of [[item, /^Could not delete "Dark mode" for good\./], ['everything', /^Could not empty the trash\./]] as const) {
    const { flow, seen } = setup(() => new Response('{"error":"Something went wrong on the server."}', { status: 500 }));
    flow.ask(what);
    await flow.confirm();
    assert.match(seen.failure, says);
    assert.match(seen.failure, /Something went wrong on the server\. Wait a moment, then try again\.$/);
    assert.equal(seen.reloads, 1);
  }
});

test('delete for good: an unreachable planner says to check the connection, asking to try again only once', async () => {
  const { flow, seen } = setup(() => { throw new TypeError('Failed to fetch'); });
  flow.ask(item);
  await flow.confirm();
  assert.match(seen.failure, /Can't reach your planner/);
  assert.equal(seen.failure.match(/try again/gi)?.length, 1);
  assert.ok(!seen.failure.includes('fetch'));
});

test('delete for good: asking again clears the old failure', async () => {
  const { flow, seen } = setup(() => new Response('{"error":"No."}', { status: 500 }));
  flow.ask(item);
  await flow.confirm();
  flow.ask(item);
  assert.equal(seen.failure, '');
});

test('delete for good: a raw error is never shown', () => {
  assert.equal(failureMessage(item, new TypeError('x is undefined')), 'Could not delete "Dark mode" for good. Wait a moment, then try again.');
});

test('delete for good: a project says its contents go too; no empty names or internal kinds', () => {
  assert.match(question({ id: 't', kind: 'project', title: 'Shop' }).body, /^The project "Shop" and everything in it /);
  assert.match(question({ id: 't', kind: 'zzz', title: '  ' }).body, /^The item "Untitled" will /);
});

test('trash page: deletes only through the question', () => {
  const page = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'pages-misc.tsx'), 'utf8');
  assert.doesNotMatch(page, /api\.(purge|emptyTrash)\b/);
  assert.match(page, /forGood\.ask\(t\)/);
  assert.match(page, /forGood\.ask\('everything'\)/);
  assert.match(page, /onConfirm=\{forGood\.confirm\} onCancel=\{forGood\.cancel\}/);
});
