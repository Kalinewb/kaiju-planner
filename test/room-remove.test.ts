// Room on your planner, the removing part: the keep rule, leftovers, names that are never touched, the order a copy with
// pictures is removed in (with a delete that fails at each step), one removal at a time, and POST /api/old-copies/remove.
// Temporary folders, file times set by hand and a fake clock; nothing here touches a real planner.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { rename, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { openDb, keepCopyBeforeUpdate } from '../server/db.ts';
import { safetyCopy } from '../server/backup.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { keptCopies, roomReader, ROOM_BUSY, KEEP_NEWEST, KEEP_DAYS, KEEP_RECENT_MS, LEFTOVER_AGE_MS } from '../server/room.ts';
import type { RemoveCalls } from '../server/room.ts';

const MB = 1024 * 1024;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const UP = 'pre-update-copies', IMP = 'pre-import-copies';

const safe = (t: TestContext) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-room-remove-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
};
const file = (path: string, bytes = 100) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, Buffer.alloc(bytes, 1)); };
/** Sets a file's or folder's time to `ago` before the fake now (negative: in the future). */
const aged = (path: string, ago: number) => { const t = new Date(NOW - ago); utimesSync(path, t, t); };
/** A copy's base name, different for each i; the time in a name is not what the keep rule reads. */
const base = (i: number) => `kaiju-2026-11-01T00-00-${String(i).padStart(2, '0')}-000Z`;
/** Writes a copy (its .db, and its -files folder when asked) with the file time `ago` before now. */
function copy(dir: string, folder: string, name: string, ago: number, pictures = false) {
  const db = join(dir, folder, `${name}.db`);
  file(db, 1000);
  aged(db, ago);
  if (pictures) {
    file(join(dir, folder, `${name}-files`, 'a.png'), 300);
    file(join(dir, folder, `${name}-files`, 'deeper', 'b.png'), 200);
    aged(join(dir, folder, `${name}-files`), ago);
  }
}
const reader = (dataDir: string, calls?: RemoveCalls, now = () => NOW) =>
  roomReader({ dataDir, statfs: () => ({ bavail: 5000 * MB, bsize: 1 }), now, calls });
const removable = async (dataDir: string, now = () => NOW) => (await reader(dataDir, undefined, now).oldCopiesAndRemovable!()).removable;
const names = async (dataDir: string) => (await removable(dataDir)).names.sort();
/** Every path under a folder, so a test can say exactly what is left. */
const tree = (p: string): string[] => existsSync(p) ? readdirSync(p).sort().flatMap((n) => {
  const path = join(p, n);
  return [path, ...(lstatSync(path).isDirectory() ? tree(path) : [])];
}) : [];

// ---------- the keep rule ----------

test('keep rule: the limits are the ones the card promises', () => {
  assert.equal(KEEP_NEWEST, 3);
  assert.equal(KEEP_DAYS, 7);
  assert.equal(KEEP_RECENT_MS, HOUR);
  assert.equal(LEFTOVER_AGE_MS, DAY);
});

test('keep rule: the 3 newest are kept however old they are, the rest of those days can go', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 6; i++) copy(dir, UP, base(i), 30 * DAY + i * HOUR); // base(0) is the newest
  assert.deepEqual(await names(dir), [3, 4, 5].map((i) => `${UP}/${base(i)}`));
});

test('keep rule: the newest of each of the last 7 days, just inside and just outside the 7th', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), 2 * HOUR + i * MIN); // the 3 newest, out of the way
  copy(dir, UP, base(10), 3 * DAY); // day 3: the newest of it, kept
  copy(dir, UP, base(11), 3 * DAY + HOUR); // day 3, not its newest
  copy(dir, UP, base(12), 7 * DAY - MIN); // just inside the 7th day, alone in it: kept
  copy(dir, UP, base(13), 7 * DAY + MIN); // just outside
  assert.deepEqual(await names(dir), [`${UP}/${base(11)}`, `${UP}/${base(13)}`]);
});

test('keep rule: anything from the last hour is kept, just inside and just outside', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), -(i + 1) * HOUR); // three in the future are the 3 newest
  copy(dir, UP, base(10), 30 * MIN); // the newest of today
  copy(dir, UP, base(11), HOUR - MIN); // only the last hour keeps it
  copy(dir, UP, base(12), HOUR + MIN); // just outside
  assert.deepEqual(await names(dir), [`${UP}/${base(12)}`]);
});

test('keep rule: copies with a time in the future are always kept, the clock may have been changed', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 6; i++) copy(dir, UP, base(i), -(i + 1) * DAY);
  copy(dir, UP, base(10), 20 * DAY);
  assert.deepEqual(await names(dir), [`${UP}/${base(10)}`]);
});

test('keep rule: each folder is judged on its own', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 4; i++) copy(dir, UP, base(i), 10 * MIN + i * MIN);
  copy(dir, IMP, base(20), 40 * DAY); // old, but the newest copy before an import
  copy(dir, UP, base(21), 40 * DAY);
  assert.deepEqual(await names(dir), [`${UP}/${base(21)}`]);
});

test('keep rule: the same answer from keptCopies itself, at the edges', () => {
  const c = (name: string, ago: number) => ({ name, time: NOW - ago });
  const kept = keptCopies([c('a', -MIN), c('b', 0), c('c', MIN), c('d', HOUR - 1), c('e', HOUR), c('f', 7 * DAY - 1), c('g', 7 * DAY), c('h', 8 * DAY)], NOW);
  // a, b, c: the 3 newest; d: last hour; e: not its day's newest (b is), and exactly an hour is outside the hour;
  // f: the 7th day's only copy; g: exactly 7 days is outside; h: older.
  assert.deepEqual([...kept].sort(), ['a', 'b', 'c', 'd', 'f']);
  assert.deepEqual([...keptCopies([], NOW)], []);
});

test('keep rule: names from the real keepCopyBeforeUpdate and safetyCopy, the -2 counter too, are removable and removed', async (t) => {
  const dir = safe(t);
  const db = openDb(join(dir, 'kaiju.db'));
  t.after(() => db.close());
  const first = keepCopyBeforeUpdate(dir, 'fingerprint-one')!;
  const second = keepCopyBeforeUpdate(dir, 'fingerprint-two')!;
  file(join(dir, 'files', 'a.png'), 700);
  const imported = safetyCopy(db, dir, join(dir, 'files'));
  const importedFiles = imported.replace(/\.db$/, '-files');
  // Three newer copies in each folder, so these are not among the 3 newest; then make them a month old.
  for (let i = 0; i < 3; i++) { copy(dir, UP, base(i), 2 * HOUR); copy(dir, IMP, base(i), 2 * HOUR); }
  for (const p of [first, second, imported, importedFiles]) aged(p, 30 * DAY);
  const want = [`${IMP}/${basename(imported, '.db')}`, `${UP}/${basename(first, '.db')}`, `${UP}/${basename(second, '.db')}`].sort();
  const before = await removable(dir);
  assert.deepEqual(before.names.slice().sort(), want);
  assert.equal(before.bytes, lstatSync(first).size + lstatSync(second).size + lstatSync(imported).size + 700);
  const r = await reader(dir).remove!(before.names);
  assert.equal(r.removed, 3);
  assert.equal(r.failed, 0);
  assert.equal(r.bytes, before.bytes);
  assert.equal(r.free, 5000 * MB);
  for (const p of [first, second, imported, importedFiles]) assert.equal(existsSync(p), false, p);
  assert.ok(existsSync(join(dir, 'files', 'a.png')), 'the live pictures are not touched');
  assert.ok(existsSync(join(dir, 'kaiju.db')), 'the live database is not touched');
});

// ---------- leftovers ----------

const LEFTOVERS = [
  [`${base(1)}.db.incomplete`, 'file'], [`${base(2)}.db.incomplete-journal`, 'file'],
  ['kaiju-20261215-184210-abc1234-files.incomplete', 'folder'], ['unfinished-kaiju-20261215-184210-abc1234-2.db.part', 'file'],
] as const;

test('leftovers: removable only when over 24 hours old, just inside and just outside', async (t) => {
  const dir = safe(t);
  for (const [name, kind] of LEFTOVERS) {
    for (const [folder, ago] of [[UP, DAY - MIN], [IMP, DAY + MIN]] as const) {
      const path = join(dir, folder, name);
      if (kind === 'folder') { file(join(path, 'a.png'), 10); } else file(path, 10);
      aged(path, ago);
    }
  }
  assert.deepEqual(await names(dir), LEFTOVERS.map(([n]) => `${IMP}/${n}`).sort());
  const r = await reader(dir).remove!(await names(dir));
  assert.deepEqual({ removed: r.removed, failed: r.failed, bytes: r.bytes }, { removed: 4, failed: 0, bytes: 40 });
  assert.deepEqual(readdirSync(join(dir, IMP)), []);
  assert.equal(readdirSync(join(dir, UP)).length, 4, 'the young ones stay');
});

test('leftovers: a .removing- folder from a stop is removable at once, also when nothing else is', async (t) => {
  const dir = safe(t);
  file(join(dir, UP, `.removing-${base(5)}`, 'a.png'), 50);
  aged(join(dir, UP, `.removing-${base(5)}`), -HOUR); // even with a time in the future
  copy(dir, UP, base(1), 10 * DAY); // the only copy: kept
  assert.deepEqual(await removable(dir), { names: [`${UP}/.removing-${base(5)}`], bytes: 50 });
  const r = await reader(dir).remove!([`${UP}/.removing-${base(5)}`]);
  assert.equal(r.removed, 1);
  assert.deepEqual(readdirSync(join(dir, UP)), [`${base(1)}.db`]);
});

test('leftovers: a .removing- link or file, or a .removing- name Kaiju does not write, is never touched', async (t) => {
  const dir = safe(t);
  mkdirSync(join(dir, 'elsewhere'));
  file(join(dir, 'elsewhere', 'keep.png'), 10);
  mkdirSync(join(dir, UP));
  symlinkSync(join(dir, 'elsewhere'), join(dir, UP, `.removing-${base(1)}`));
  file(join(dir, UP, `.removing-${base(2)}`), 10);
  file(join(dir, UP, '.removing-my-holiday', 'a.png'), 10);
  assert.deepEqual(await names(dir), []);
  await reader(dir).remove!([`${UP}/.removing-${base(1)}`, `${UP}/.removing-${base(2)}`, `${UP}/.removing-my-holiday`]);
  assert.ok(existsSync(join(dir, 'elsewhere', 'keep.png')));
  assert.equal(readdirSync(join(dir, UP)).length, 3);
});

// ---------- what is never touched ----------

test('never touched: text saved when an update failed, links, unknown names, daily-copies, files and kaiju.db, also when sent', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), 2 * HOUR);
  const old = (p: string) => { file(p, 10); aged(p, 60 * DAY); return p; };
  const protectedFiles = [
    old(join(dir, UP, 'kaiju-written-after-failed-update-20261101-101010.db')),
    old(join(dir, IMP, 'kaiju-written-after-failed-update-20261101-101010-2.db')),
    old(join(dir, UP, 'kaiju-notes.db')), old(join(dir, UP, `${base(30)}.db.bak`)), old(join(dir, UP, `my-${base(31)}.db`)),
    old(join(dir, 'daily-copies', `${base(32)}.db`)), old(join(dir, 'daily-copies', 'kaiju-2026-11-01.db')),
    old(join(dir, 'files', `${base(33)}.db`)), old(join(dir, 'kaiju.db')), old(join(dir, 'outside.db')),
  ];
  symlinkSync(join(dir, 'outside.db'), join(dir, UP, `${base(34)}.db`)); // a link with a copy's name
  symlinkSync(join(dir, 'files'), join(dir, UP, `${base(35)}-files`));
  const sent = [
    `${UP}/kaiju-written-after-failed-update-20261101-101010.db`, `${UP}/kaiju-written-after-failed-update-20261101-101010`,
    `${IMP}/kaiju-written-after-failed-update-20261101-101010-2.db`, `${UP}/kaiju-notes`, `${UP}/kaiju-notes.db`,
    `daily-copies/${base(32)}`, `daily-copies/kaiju-2026-11-01.db`, `files/${base(33)}`, 'files', 'daily-copies',
    'kaiju.db', 'kaiju', '../kaiju.db', `${UP}/../kaiju.db`, `${UP}/../files`, join(dir, 'kaiju.db'), join(dir, UP, `${base(0)}.db`),
    `/${UP}/${base(0)}`, `${UP}/${base(34)}`, `${UP}/${base(35)}`, `${UP}/${base(0)}`, '', '.', '..', '*',
  ];
  const before = tree(dir);
  assert.deepEqual(await names(dir), []);
  const r = await reader(dir).remove!(sent);
  assert.deepEqual(r, { removed: 0, bytes: 0, failed: 0, free: 5000 * MB });
  assert.deepEqual(tree(dir), before);
  for (const p of protectedFiles) assert.ok(existsSync(p), p);
});

test('never touched: a folder of copies that is a link is left alone, even with removable names inside', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 5; i++) copy(dir, 'real', base(i), 30 * DAY + i * HOUR);
  symlinkSync(join(dir, 'real'), join(dir, UP));
  assert.deepEqual(await names(dir), []);
  await reader(dir).remove!([3, 4].map((i) => `${UP}/${base(i)}`).concat(`real/${base(4)}`));
  assert.equal(readdirSync(join(dir, 'real')).length, 5);
});

test('a name that became a kept copy since the list was read is not removed', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 4; i++) copy(dir, UP, base(i), 30 * DAY + i * HOUR);
  const listed = await names(dir);
  assert.deepEqual(listed, [`${UP}/${base(3)}`]);
  aged(join(dir, UP, `${base(3)}.db`), 10 * MIN); // it is now the newest
  const r = await reader(dir).remove!(listed);
  assert.deepEqual({ removed: r.removed, failed: r.failed }, { removed: 0, failed: 0 });
  assert.ok(existsSync(join(dir, UP, `${base(3)}.db`)));
});

test('the clock decides: a copy kept a minute ago is removable once its hour has passed', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), -(2 + i) * HOUR); // still in the future an hour from now
  copy(dir, UP, base(10), 10 * MIN);
  copy(dir, UP, base(11), 20 * MIN);
  assert.deepEqual((await removable(dir)).names, []);
  const later = () => NOW + HOUR; // base(11) is now 80 minutes old and not the newest of its day
  assert.deepEqual((await removable(dir, later)).names, [`${UP}/${base(11)}`]);
  assert.equal((await reader(dir, undefined, later).remove!([`${UP}/${base(11)}`])).removed, 1);
});

// ---------- the order a copy with pictures is removed in ----------

type Step = 'rename' | 'unlink' | 'rename back' | 'rm';
/** The real calls, recorded; `fail` makes the named step throw (a full stop or a permission problem). */
function recorded(dir: string, fail: Step[] = [], partialRm = false) {
  const steps: string[] = [];
  const db = join(dir, UP, `${base(9)}.db`), files = join(dir, UP, `${base(9)}-files`), parked = join(dir, UP, `.removing-${base(9)}`);
  const no = (step: Step) => { if (fail.includes(step)) throw Object.assign(new Error(`${step} refused`), { code: 'EACCES' }); };
  const calls: RemoveCalls = {
    async rename(from, to) {
      const step: Step = from === files ? 'rename' : 'rename back';
      steps.push(step);
      no(step);
      await rename(from, to);
    },
    async unlink(path) {
      steps.push('unlink');
      assert.equal(path, db);
      assert.equal(existsSync(files), false, 'the pictures are renamed before the database is deleted');
      no('unlink');
      await unlink(path);
    },
    async rm(path, options) {
      steps.push('rm');
      assert.equal(path, parked);
      assert.equal(existsSync(db), false, 'the long delete never runs while the database still looks like a whole copy');
      if (partialRm) await rm(join(path, 'a.png'));
      no('rm');
      await rm(path, options);
    },
  };
  return { calls, steps, db, files, parked };
}
/** One copy with pictures, a month old, that the keep rule lets go. */
function oneRemovableCopy(dir: string) {
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), 2 * HOUR);
  copy(dir, UP, base(9), 30 * DAY, true);
  return `${UP}/${base(9)}`;
}
/** Never a partial folder ending in -files: any -files folder there has both its pictures. */
const noPartialFiles = (dir: string) => {
  for (const n of readdirSync(join(dir, UP)).filter((n) => n.endsWith('-files'))) {
    assert.deepEqual(tree(join(dir, UP, n)).map((p) => p.slice(join(dir, UP, n).length)), ['/a.png', '/deeper', '/deeper/b.png'], n);
  }
};

test('removal order: rename the pictures to .removing-, delete the database, then delete the renamed folder', async (t) => {
  const dir = safe(t);
  const name = oneRemovableCopy(dir);
  assert.deepEqual(await removable(dir), { names: [name], bytes: 1500 });
  const { calls, steps } = recorded(dir);
  assert.deepEqual(await reader(dir, calls).remove!([name]), { removed: 1, bytes: 1500, failed: 0, free: 5000 * MB });
  assert.deepEqual(steps, ['rename', 'unlink', 'rm']);
  assert.deepEqual(readdirSync(join(dir, UP)).sort(), [0, 1, 2].map((i) => `${base(i)}.db`));
});

test('removal order: when the rename fails, nothing is changed and the copy counts as failed', async (t) => {
  const dir = safe(t);
  const name = oneRemovableCopy(dir);
  const { calls, steps, db, files, parked } = recorded(dir, ['rename']);
  const r = await reader(dir, calls).remove!([name]);
  assert.deepEqual({ removed: r.removed, failed: r.failed, bytes: r.bytes }, { removed: 0, failed: 1, bytes: 0 });
  assert.deepEqual(steps, ['rename']);
  assert.ok(existsSync(db) && existsSync(files) && !existsSync(parked));
  noPartialFiles(dir);
});

test('removal order: when the database cannot be deleted, the pictures are renamed back and the copy stays whole', async (t) => {
  const dir = safe(t);
  const name = oneRemovableCopy(dir);
  const { calls, steps, db, files, parked } = recorded(dir, ['unlink']);
  const r = await reader(dir, calls).remove!([name]);
  assert.deepEqual({ removed: r.removed, failed: r.failed }, { removed: 0, failed: 1 });
  assert.deepEqual(steps, ['rename', 'unlink', 'rename back']);
  assert.ok(existsSync(db) && existsSync(files) && !existsSync(parked));
  noPartialFiles(dir);
  assert.deepEqual((await removable(dir)).names, [name], 'still offered next time');
});

test('removal order: a stop before the database was deleted leaves it whole, and its .removing- folder goes with it later', async (t) => {
  const dir = safe(t);
  const name = oneRemovableCopy(dir);
  // The database cannot be deleted and the rename back fails too: the same as the planner stopping between the two.
  const { calls, db, files, parked } = recorded(dir, ['unlink', 'rename back']);
  assert.equal((await reader(dir, calls).remove!([name])).failed, 1);
  assert.ok(existsSync(db) && !existsSync(files) && existsSync(parked));
  noPartialFiles(dir);
  // The .removing- folder belongs to a database that is still there: it is not removable on its own, only with its copy.
  const next = await removable(dir);
  assert.deepEqual(next, { names: [name], bytes: 1500 });
  const again = recorded(dir);
  assert.equal((await reader(dir, again.calls).remove!([name])).removed, 1);
  assert.deepEqual(again.steps, ['unlink', 'rm']);
  assert.ok(!existsSync(db) && !existsSync(parked));
});

test('removal order: a stopped removal whose copy is now kept never deletes its pictures, and gives them their name back', async (t) => {
  const dir = safe(t);
  copy(dir, UP, base(9), 2 * HOUR); // the only copy, so it is kept
  file(join(dir, UP, `.removing-${base(9)}`, 'a.png'), 10); // its pictures, from a stopped removal
  const before = tree(dir);
  assert.deepEqual(await names(dir), []);
  assert.deepEqual(tree(dir), before, 'reading changes nothing');
  const r = await reader(dir).remove!([`${UP}/.removing-${base(9)}`, `${UP}/${base(9)}`]);
  assert.deepEqual({ removed: r.removed, failed: r.failed }, { removed: 0, failed: 0 });
  assert.ok(existsSync(join(dir, UP, `${base(9)}-files`, 'a.png')), 'a whole copy again');
  assert.equal(existsSync(join(dir, UP, `.removing-${base(9)}`)), false);
  assert.ok(existsSync(join(dir, UP, `${base(9)}.db`)));
});

test('removal order: a stopped removal is never renamed back over a -files folder that is there', async (t) => {
  const dir = safe(t);
  copy(dir, UP, base(9), 2 * HOUR, true);
  file(join(dir, UP, `.removing-${base(9)}`, 'old.png'), 10);
  await reader(dir).remove!([]);
  assert.ok(existsSync(join(dir, UP, `${base(9)}-files`, 'a.png')));
  assert.ok(existsSync(join(dir, UP, `.removing-${base(9)}`, 'old.png')));
});

test('removal order: when the folder delete fails halfway, nothing ends in -files and what is left is removable at once', async (t) => {
  const dir = safe(t);
  const name = oneRemovableCopy(dir);
  const { calls, steps, db, files, parked } = recorded(dir, ['rm'], true);
  const r = await reader(dir, calls).remove!([name]);
  assert.deepEqual({ removed: r.removed, failed: r.failed }, { removed: 0, failed: 1 });
  assert.deepEqual(steps, ['rename', 'unlink', 'rm']);
  assert.ok(!existsSync(db) && !existsSync(files) && existsSync(parked));
  noPartialFiles(dir);
  const next = await removable(dir);
  assert.deepEqual(next, { names: [`${UP}/.removing-${base(9)}`], bytes: 200 });
  assert.equal((await reader(dir).remove!(next.names)).removed, 1);
  assert.ok(!existsSync(parked));
});

test('removal order: a copy that cannot be removed does not stop the others, and the answer counts both', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), 2 * HOUR);
  copy(dir, UP, base(9), 30 * DAY, true);
  copy(dir, UP, base(8), 31 * DAY);
  copy(dir, UP, base(7), 32 * DAY);
  const { calls } = recorded(dir, ['unlink']);
  const pass: RemoveCalls = { ...calls, unlink: (p) => (p.endsWith(`${base(9)}.db`) ? calls.unlink(p) : unlink(p)) };
  const r = await reader(dir, pass).remove!(await names(dir));
  assert.deepEqual({ removed: r.removed, failed: r.failed, bytes: r.bytes }, { removed: 2, failed: 1, bytes: 2000 });
  assert.ok(existsSync(join(dir, UP, `${base(9)}.db`)) && existsSync(join(dir, UP, `${base(9)}-files`)));
});

test('a pictures folder whose database is already gone is removed through .removing- too', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, IMP, base(i), 2 * HOUR);
  file(join(dir, IMP, `${base(9)}-files`, 'a.png'), 40);
  aged(join(dir, IMP, `${base(9)}-files`), 30 * DAY);
  const seen: string[] = [];
  const calls: RemoveCalls = { rename: async (a, b) => { seen.push(`rename ${basename(a)} ${basename(b)}`); await rename(a, b); }, unlink: async (p) => { seen.push(`unlink ${basename(p)}`); await unlink(p); }, rm: async (p, o) => { seen.push(`rm ${basename(p)}`); await rm(p, o); } };
  assert.equal((await reader(dir, calls).remove!([`${IMP}/${base(9)}`])).removed, 1);
  assert.deepEqual(seen, [`rename ${base(9)}-files .removing-${base(9)}`, `rm .removing-${base(9)}`]);
});

// ---------- one removal at a time ----------

test('two removals at once: the second is refused with a 409 while the first runs, and the next one works', async (t) => {
  const dir = safe(t);
  for (let i = 0; i < 3; i++) copy(dir, UP, base(i), 2 * HOUR);
  copy(dir, UP, base(8), 31 * DAY);
  copy(dir, UP, base(7), 32 * DAY);
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let first = true;
  const calls: RemoveCalls = { rename, rm, unlink: async (p) => { if (first) { first = false; await held; } await unlink(p); } };
  const r = reader(dir, calls);
  const running = r.remove!([`${UP}/${base(8)}`]);
  await new Promise((done) => setTimeout(done, 20));
  await assert.rejects(r.remove!([`${UP}/${base(7)}`]), { status: 409, message: ROOM_BUSY });
  assert.ok(existsSync(join(dir, UP, `${base(7)}.db`)), 'the refused one removed nothing');
  release();
  assert.equal((await running).removed, 1);
  assert.equal((await r.remove!([`${UP}/${base(7)}`])).removed, 1, 'free again once the first is done');
});

test('a removal that meets an unexpected error is still over: the next one can start', async (t) => {
  const dir = safe(t);
  const r = roomReader({ dataDir: dir, statfs: () => { throw new Error('no disk'); }, now: () => NOW });
  assert.deepEqual(await r.remove!([]), { removed: 0, bytes: 0, failed: 0, free: null });
  assert.deepEqual(await r.remove!([]), { removed: 0, bytes: 0, failed: 0, free: null });
});

// ---------- POST /api/old-copies/remove ----------

async function setup(t: TestContext, calls?: RemoveCalls) {
  const dataDir = safe(t);
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => db.close());
  for (let i = 0; i < 3; i++) copy(dataDir, UP, base(i), 2 * HOUR);
  copy(dataDir, UP, base(8), 31 * DAY, true);
  copy(dataDir, UP, base(7), 32 * DAY);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), room: reader(dataDir, calls) });
  const h = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const req = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { ...h, ...hdr }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: h, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (method: string, path: string, body?: unknown) => req(method, path, body, { cookie });
  const turnOn = async () => assert.equal((await owner('POST', '/api/experimental', { planner_room: true })).json.planner_room, true);
  const everything = () => tree(dataDir);
  return { req, owner, turnOn, everything, dataDir };
}
const TWO = [`${UP}/${base(7)}`, `${UP}/${base(8)}`];

test('remove route: the owner sees what can go, removes it, and is told how much came back', async (t) => {
  const { owner, turnOn, dataDir } = await setup(t);
  await turnOn();
  const listed = await owner('GET', '/api/old-copies');
  assert.equal(listed.status, 200);
  assert.deepEqual({ ...listed.json, removable: { ...listed.json.removable, names: listed.json.removable.names.sort() } },
    { free: 5000 * MB, low: false, copies: 5, bytes: 5 * 1000 + 500, kept_for_help: 0, unchecked: [], removable: { names: TWO, bytes: 2500 } });
  const r = await owner('POST', '/api/old-copies/remove', { names: listed.json.removable.names });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { removed: 2, bytes: 2500, failed: 0, free: 5000 * MB });
  assert.deepEqual(readdirSync(join(dataDir, UP)).sort(), [0, 1, 2].map((i) => `${base(i)}.db`));
  assert.deepEqual((await owner('GET', '/api/old-copies')).json.removable, { names: [], bytes: 0 });
});

test('remove route: needs a login, and refuses every token level, with the switch on or off, removing nothing', async (t) => {
  const { req, owner, turnOn, everything } = await setup(t);
  assert.equal((await req('POST', '/api/old-copies/remove', { names: TWO })).status, 401);
  const before = everything();
  for (const on of [false, true]) {
    if (on) await turnOn();
    for (const scope of ['drafts', 'manager', 'admin', 'full']) {
      const { token } = (await owner('POST', '/api/tokens', { name: `${scope}-${on}`, scope })).json;
      const r = await req('POST', '/api/old-copies/remove', { names: TWO }, { authorization: `Bearer ${token}` });
      assert.equal(r.status, 403, `${scope}: ${JSON.stringify(r.json)}`);
      // drafts and manager are stopped by the token levels (route-scopes.test.ts), admin and full by the handler itself.
      if (scope === 'admin' || scope === 'full') assert.deepEqual(r.json, { error: 'Only you, signed in to the app, can remove old copies.' });
      else assert.equal(r.json.needs_scope, 'admin');
    }
  }
  assert.deepEqual(everything(), before);
});

test('remove route: with the switch off it answers 409 in plain words and removes nothing', async (t) => {
  const { owner, everything } = await setup(t);
  const before = everything();
  const r = await owner('POST', '/api/old-copies/remove', { names: TWO });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /switched off, so nothing was removed/);
  assert.match(r.json.error, /Settings/);
  assert.deepEqual(everything(), before);
});

test('remove route: names that are not a list of text get a plain 400 and nothing is removed', async (t) => {
  const { owner, turnOn, everything } = await setup(t);
  await turnOn();
  const before = everything();
  for (const body of [{}, { names: `${UP}/${base(7)}` }, { names: [1] }, { names: [`${UP}/${base(7)}`, null] }, { names: { 0: `${UP}/${base(7)}` } }, [TWO], 'not json', undefined]) {
    const r = await owner('POST', '/api/old-copies/remove', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(r.json, { error: 'Kaiju did not understand which old copies to remove, so nothing was removed. Reload the page, then try again.' });
  }
  assert.deepEqual(everything(), before);
});

test("remove route: '../kaiju.db', absolute paths and kept copies sent by hand remove nothing", async (t) => {
  const { owner, turnOn, everything, dataDir } = await setup(t);
  await turnOn();
  const before = everything();
  const r = await owner('POST', '/api/old-copies/remove', { names: ['../kaiju.db', `${UP}/../kaiju.db`, join(dataDir, 'kaiju.db'), join(dataDir, UP, `${base(7)}.db`), '/etc/passwd', `${UP}/${base(0)}`, 'kaiju.db', `${UP}/${base(7)}.db`] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { removed: 0, bytes: 0, failed: 0, free: 5000 * MB });
  assert.deepEqual(everything(), before);
});

test('remove route: a second removal during the first gets 409, and other requests are still answered meanwhile', async (t) => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let started!: () => void;
  const begun = new Promise<void>((done) => { started = done; });
  const { owner, turnOn, dataDir } = await setup(t, { rename, rm, unlink: async (p) => { started(); await held; await unlink(p); } });
  await turnOn();
  const first = owner('POST', '/api/old-copies/remove', { names: TWO });
  await begun;
  const second = await owner('POST', '/api/old-copies/remove', { names: TWO });
  assert.equal(second.status, 409);
  assert.deepEqual(second.json, { error: 'Old copies are already being removed.' });
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: true, free: 5000 * MB, low: false }, 'answered while the removal waits');
  assert.equal((await owner('GET', '/api/whoami')).status, 200);
  release();
  assert.deepEqual((await first).json, { removed: 2, bytes: 2500, failed: 0, free: 5000 * MB });
  assert.deepEqual(readdirSync(join(dataDir, UP)).sort(), [0, 1, 2].map((i) => `${base(i)}.db`));
});

test('remove route: a planner started without a way to remove answers plainly, and GET offers nothing', async (t) => {
  const dataDir = safe(t);
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => db.close());
  const real = reader(dataDir);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), room: { room: real.room, oldCopies: real.oldCopies } });
  const h = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const cookie = (await app.request('/api/auth/login', { method: 'POST', headers: h, body: JSON.stringify({ password: 'correct horse battery' }) })).headers.get('set-cookie')!.split(';')[0];
  await app.request('/api/experimental', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ planner_room: true }) });
  const got = await (await app.request('/api/old-copies', { headers: { ...h, cookie } })).json() as Record<string, unknown>;
  assert.equal('removable' in got, false);
  const res = await app.request('/api/old-copies/remove', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ names: [] }) });
  assert.equal(res.status, 503);
  assert.match(((await res.json()) as { error: string }).error, /nothing was removed\. Ask whoever set up your planner/);
});

test('room.ts removes with async calls only, so other requests are answered while a big folder is deleted', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../server/room.ts', import.meta.url), 'utf8');
  assert.match(source, /import \{[^}]*\brename\b[^}]*\brm\b[^}]*\bunlink\b[^}]*\} from 'node:fs\/promises'/);
  assert.doesNotMatch(source, /\b(rmSync|unlinkSync|renameSync|rmdirSync)\b/);
});
