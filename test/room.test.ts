// Room on your planner, the reading part (server/room.ts): free room, "low", and which files count as old copies. Nothing
// here changes or removes a file.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, keepCopyBeforeUpdate } from '../server/db.ts';
import { safetyCopy } from '../server/backup.ts';
import { freeRoom, isLow, roomReader, LOW_FREE_BYTES } from '../server/room.ts';

const MB = 1024 * 1024;

/** A fresh data folder, removed after the test (also when a test made a folder unreadable). */
const safe = (t: TestContext) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-room-'));
  t.after(() => {
    for (const f of ['pre-update-copies', 'pre-import-copies']) try { chmodSync(join(dataDir, f), 0o700); } catch { /* not there */ }
    rmSync(dataDir, { recursive: true, force: true });
  });
  return dataDir;
};

const file = (path: string, bytes: number) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, Buffer.alloc(bytes, 1)); };
const roomWith = (dataDir: string, free = 10_000 * MB) => roomReader({ dataDir, statfs: () => ({ bavail: free, bsize: 1 }) });

// The names the four writers use.
const ISO = 'kaiju-2026-12-15T18-42-10-123Z';
const ISO_2 = 'kaiju-2026-12-15T18-42-10-123Z-2';
const SH = 'kaiju-20261215-184210-abc1234';
const SH_2 = 'kaiju-20261215-184210-abc1234-2';

test('room: names from db.ts, backup.ts and both update scripts are copies, a counter too', async (t) => {
  const dir = safe(t);
  for (const base of [ISO, ISO_2, SH, SH_2]) file(join(dir, 'pre-update-copies', `${base}.db`), 1000);
  for (const base of [ISO, SH_2]) file(join(dir, 'pre-import-copies', `${base}.db`), 500);
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.copies, 6);
  assert.equal(r.bytes, 4 * 1000 + 2 * 500);
});

test('room: copies the real writers make are found: keepCopyBeforeUpdate and safetyCopy', async (t) => {
  const dir = safe(t);
  const db = openDb(join(dir, 'kaiju.db'));
  t.after(() => db.close());
  const first = keepCopyBeforeUpdate(dir, 'fingerprint-one');
  const second = keepCopyBeforeUpdate(dir, 'fingerprint-two'); // the same millisecond gets "-2"
  assert.ok(first && second);
  file(join(dir, 'files', 'a.png'), 700);
  const imported = safetyCopy(db, dir, join(dir, 'files'));
  assert.ok(statSync(imported.replace(/\.db$/, '-files')).isDirectory());
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.copies, 3);
  assert.equal(r.bytes, statSync(first).size + statSync(second).size + statSync(imported).size + 700);
  assert.deepEqual(r.unchecked, []);
  assert.equal(r.kept_for_help, 0);
});

test('room: a database and its -files folder are one copy, and their sizes are added', async (t) => {
  const dir = safe(t);
  file(join(dir, 'pre-update-copies', `${SH}.db`), 1000);
  file(join(dir, 'pre-update-copies', `${SH}-files`, 'one.png'), 300);
  file(join(dir, 'pre-update-copies', `${SH}-files`, 'deeper', 'two.png'), 200);
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.copies, 1);
  assert.equal(r.bytes, 1500);
});

test('room: a pictures folder whose database is gone is still one copy', async (t) => {
  const dir = safe(t);
  file(join(dir, 'pre-import-copies', `${ISO}-files`, 'one.png'), 300);
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.copies, 1);
  assert.equal(r.bytes, 300);
});

test('room: links, unknown names, unfinished files, other folders and kaiju.db are never counted', async (t) => {
  const dir = safe(t);
  const copies = join(dir, 'pre-update-copies');
  file(join(dir, 'outside.db'), 9999);
  mkdirSync(join(dir, 'elsewhere'));
  file(join(dir, 'elsewhere', 'one.png'), 9999);
  mkdirSync(copies, { recursive: true });
  symlinkSync(join(dir, 'outside.db'), join(copies, `${ISO}.db`)); // a link, with a real copy's name
  symlinkSync(join(dir, 'elsewhere'), join(copies, `${SH}-files`)); // a link to a folder
  symlinkSync(join(dir, 'nowhere'), join(copies, `${SH_2}.db`)); // a link that points nowhere
  for (const name of [
    'kaiju-notes.db', 'kaiju-2026-12-15.db', 'kaiju-2026-12-15T18-42-10-123Z.db.incomplete', `${ISO}.db-journal`, `${ISO}-files.incomplete`,
    `unfinished-${SH}.db.part`, `${SH}.db.bak`, `my-${SH}.db`, `${SH}.DB`, 'kaiju-20261215-184210-.db', 'kaiju-20261215-184210-xyz.db', 'kaiju.db', 'readme.txt',
  ]) file(join(copies, name), 5000);
  mkdirSync(join(copies, `${ISO_2}.db`)); // a folder where a database should be
  file(join(copies, `${SH}.db-files`), 5000);
  file(join(copies, `${ISO}-files`), 5000); // a file where a folder should be
  file(join(dir, 'kaiju.db'), 5000);
  file(join(dir, 'daily-copies', 'kaiju-2026-12-15.db'), 5000);
  file(join(dir, 'daily-copies', `${ISO}.db`), 5000); // even with a name that would count in the right folder
  file(join(dir, 'files', `${ISO}.db`), 5000);
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.copies, 0);
  assert.equal(r.bytes, 0);
  assert.equal(r.kept_for_help, 0);
  assert.deepEqual(r.unchecked, []);
});

test('room: text saved when an update failed is reported on its own, and never counted as a copy', async (t) => {
  const dir = safe(t);
  const copies = join(dir, 'pre-update-copies');
  file(join(copies, 'kaiju-written-after-failed-update-20261215-184210.db'), 7000);
  file(join(copies, 'kaiju-written-after-failed-update-20261215-184210-2.db'), 7000);
  file(join(copies, `${SH}.db`), 1000);
  file(join(dir, 'outside.db'), 10);
  symlinkSync(join(dir, 'outside.db'), join(copies, 'kaiju-written-after-failed-update-20261216-000000.db')); // a link is not one
  const r = await roomWith(dir).oldCopies();
  assert.equal(r.kept_for_help, 2);
  assert.equal(r.copies, 1);
  assert.equal(r.bytes, 1000);
});

test('room: a folder that is a link, or not a folder, is named in unchecked and left alone; a missing one is no copies', async (t) => {
  const dir = safe(t);
  mkdirSync(join(dir, 'real'));
  file(join(dir, 'real', `${SH}.db`), 1000);
  symlinkSync(join(dir, 'real'), join(dir, 'pre-update-copies'));
  assert.deepEqual(await roomWith(dir).oldCopies(), { free: 10_000 * MB, low: false, copies: 0, bytes: 0, kept_for_help: 0, unchecked: ['pre-update-copies'] });
  rmSync(join(dir, 'pre-update-copies'));
  file(join(dir, 'pre-import-copies'), 10); // a file where the folder should be
  const r = await roomWith(dir).oldCopies();
  assert.deepEqual(r.unchecked, ['pre-import-copies']);
  assert.equal(r.copies, 0);
  rmSync(join(dir, 'pre-import-copies'));
  assert.deepEqual((await roomWith(dir).oldCopies()).unchecked, [], 'no folder yet: nothing to check');
});

test('room: one folder that cannot be read does not hide the other', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root can read any folder');
  const dir = safe(t);
  file(join(dir, 'pre-update-copies', `${SH}.db`), 1000);
  file(join(dir, 'pre-import-copies', `${ISO}.db`), 400);
  chmodSync(join(dir, 'pre-update-copies'), 0o000);
  const r = await roomWith(dir).oldCopies();
  assert.deepEqual(r.unchecked, ['pre-update-copies']);
  assert.equal(r.copies, 1);
  assert.equal(r.bytes, 400);
});

test('room: reading changes nothing on disk', async (t) => {
  const dir = safe(t);
  file(join(dir, 'pre-update-copies', `${SH}.db`), 1000);
  file(join(dir, 'pre-update-copies', `${SH}-files`, 'a.png'), 10);
  file(join(dir, 'pre-import-copies', 'kaiju-written-after-failed-update-20261215-184210.db'), 10);
  const snapshot = (p: string): string[] => readdirSync(p, { withFileTypes: true }).flatMap((e) => {
    const path = join(p, e.name);
    return [`${path} ${e.isDirectory() ? 'dir' : statSync(path).size + ' ' + statSync(path).mtimeMs}`, ...(e.isDirectory() ? snapshot(path) : [])];
  });
  const before = snapshot(dir);
  const reader = roomWith(dir);
  await reader.oldCopies(); reader.room();
  assert.deepEqual(snapshot(dir), before);
});

test('room: free room is bavail times bsize, and null when the disk cannot be asked', () => {
  assert.equal(freeRoom('/data', () => ({ bavail: 250, bsize: 4096 })), 1_024_000);
  assert.equal(freeRoom('/data', () => ({ bavail: 3n, bsize: 4096n })), 12288);
  assert.equal(freeRoom('/data', () => { throw new Error('no such disk'); }), null);
  assert.equal(freeRoom('/data', () => ({ bavail: NaN, bsize: 4096 })), null);
  assert.equal(typeof freeRoom(tmpdir()), 'number', 'the real disk answers');
});

test('room: low under 500 MB, and under 3 times the database, just under and just over', () => {
  assert.equal(LOW_FREE_BYTES, 500 * MB);
  assert.equal(isLow(500 * MB - 1, 1), true);
  assert.equal(isLow(500 * MB, 1), false);
  assert.equal(isLow(500 * MB + 1, 1), false);
  const db = 400 * MB; // three times it is 1200 MB
  assert.equal(isLow(3 * db - 1, db), true);
  assert.equal(isLow(3 * db, db), false);
  assert.equal(isLow(3 * db + 1, db), false);
  assert.equal(isLow(null, db), false, 'not known is not claimed to be low');
});

test('room: the reader measures kaiju.db itself, and a missing database counts as nothing', (t) => {
  const dir = safe(t);
  const at = (free: number) => roomWith(dir, free).room();
  assert.deepEqual(at(600 * MB), { free: 600 * MB, low: false });
  file(join(dir, 'kaiju.db'), 1);
  truncateSync(join(dir, 'kaiju.db'), 300 * MB); // a sparse file: three times it is 900 MB
  assert.deepEqual(at(900 * MB - 1), { free: 900 * MB - 1, low: true });
  assert.deepEqual(at(900 * MB), { free: 900 * MB, low: false });
  assert.deepEqual(roomReader({ dataDir: dir, statfs: () => { throw new Error('no'); } }).room(), { free: null, low: false });
});

test('room: oldCopies carries the same free and low as room, and a failed statfs still lists the copies', async (t) => {
  const dir = safe(t);
  file(join(dir, 'pre-update-copies', `${SH}.db`), 1000);
  const r = await roomReader({ dataDir: dir, statfs: () => { throw new Error('no'); } }).oldCopies();
  assert.deepEqual(r, { free: null, low: false, copies: 1, bytes: 1000, kept_for_help: 0, unchecked: [] });
  assert.deepEqual(await roomWith(dir, 100 * MB).oldCopies(), { free: 100 * MB, low: true, copies: 1, bytes: 1000, kept_for_help: 0, unchecked: [] });
});

test('room: the folders are read with async calls, so a big pictures copy does not hold up other requests', () => {
  const source = readFileSync(new URL('../server/room.ts', import.meta.url), 'utf8');
  assert.match(source, /from 'node:fs\/promises'/);
  assert.doesNotMatch(source, /\b(readdirSync|statSync|readFileSync|rmSync|unlinkSync|renameSync|writeFileSync)\b/);
});
