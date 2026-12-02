import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { chatFeed, CHAT_PAGE } from '../server/chat.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';

function setup(count: number) {
  const db = openDb(':memory:');
  const store = new Store(db);
  saveExperimentalSettings(db, { chat: true });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  for (let i = 0; i < count; i++) store.addComment(pid, 'm' + i, 'Claude Code');
  return { db, store, pid };
}

test('chat paging: entries that share one time are never lost between pages', () => {
  const { db, store, pid } = setup(120);
  db.prepare('UPDATE comments SET at = ?').run('2026-01-01T00:00:00.000Z');
  // 40 of the 120 get a later time; the other 80 share the earlier one.
  db.prepare('UPDATE comments SET at = ? WHERE rowid % 3 = 0').run('2026-01-01T00:00:01.000Z');
  const seen: string[] = [];
  let before: string | undefined;
  let last: ReturnType<typeof chatFeed> | undefined;
  for (let n = 0; n < 10; n++) {
    last = chatFeed(store, pid, before);
    seen.push(...last.entries.map((e) => (e as { body: string }).body));
    if (!last.has_more) break;
    before = last.entries[0].at;
  }
  assert.equal(last!.has_more, false);
  assert.equal(seen.length, 120);
  assert.equal(new Set(seen).size, 120);
});

test('chat paging: an ordinary feed of 50 or fewer entries is unchanged', () => {
  const { db, store, pid } = setup(CHAT_PAGE);
  for (let i = 0; i < CHAT_PAGE; i++) db.prepare('UPDATE comments SET at = ? WHERE body = ?').run(`2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, 'm' + i);
  const p = chatFeed(store, pid);
  assert.equal(p.entries.length, CHAT_PAGE);
  assert.equal(p.has_more, false);
  assert.deepEqual(p.entries.map((e) => (e as { body: string }).body), Array.from({ length: CHAT_PAGE }, (_, i) => 'm' + i));
});

test('chat paging: without shared times a page is still exactly 50', () => {
  const { db, store, pid } = setup(CHAT_PAGE + 10);
  for (let i = 0; i < CHAT_PAGE + 10; i++) db.prepare('UPDATE comments SET at = ? WHERE body = ?').run(`2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`, 'm' + i);
  const p = chatFeed(store, pid);
  assert.equal(p.entries.length, CHAT_PAGE);
  assert.equal(p.has_more, true);
});
