// Daily safety copies (experimental, daily_copies): when a copy is made, what is kept, what is never touched, and what
// the owner is told when one cannot be made.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { setS } from '../server/settings.ts';
import { COPY_FAILED, dailyCopies } from '../server/daily-copies.ts';

const HOUR = 60 * 60_000;

function setup(t: TestContext, { on = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-daily-'));
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  new Store(db).create({ kind: 'project', data: { name: 'Garden' } });
  if (on) setS(db, 'exp_daily_copies', '1');
  const clock = { at: new Date(2026, 5, 1, 9, 0).getTime() };
  const copies = dailyCopies({ db, dataDir, now: () => clock.at });
  const dir = join(dataDir, 'daily-copies');
  const setTime = (name: string, at: number) => utimesSync(join(dir, name), new Date(at), new Date(at));
  /** Runs, and dates what it made by the test's clock, as the real clock would. */
  const run = async () => {
    const files = () => (existsSync(dir) && lstatSync(dir).isDirectory() ? readdirSync(dir) : []);
    const before = new Set(files());
    await copies.run();
    const made = files().filter((n) => !before.has(n));
    for (const name of made) setTime(name, clock.at);
    return made;
  };
  return { db, dataDir, dir, clock, copies, run, setTime };
}

const projectsIn = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT title FROM entities WHERE kind='project'").all().map((r) => (r as { title: string }).title); }
  finally { db.close(); }
};

test('daily copies: off, nothing is made', async (t) => {
  const p = setup(t, { on: false });
  await p.run();
  assert.equal(existsSync(p.dir), false);
  assert.deepEqual(p.copies.list(), []);
});

test('daily copies: on, one complete copy named for the local day that holds the projects', async (t) => {
  const p = setup(t);
  await p.run();
  assert.deepEqual(readdirSync(p.dir), ['kaiju-2026-06-01.db']);
  assert.deepEqual(projectsIn(join(p.dir, 'kaiju-2026-06-01.db')), ['Garden']);
  const [copy] = p.copies.list();
  assert.deepEqual({ ...copy }, { name: 'kaiju-2026-06-01.db', day: '2026-06-01', bytes: lstatSync(join(p.dir, copy.name)).size, made: new Date(p.clock.at).toISOString() });
  assert.equal(p.copies.lastError(), null);
});

test('daily copies: nothing new after 2 hours, the next one after 21', async (t) => {
  const p = setup(t);
  await p.run();
  p.clock.at += 2 * HOUR;
  assert.deepEqual(await p.run(), []);
  p.clock.at += 19 * HOUR;
  assert.deepEqual(await p.run(), ['kaiju-2026-06-02.db']);
  assert.deepEqual(p.copies.list().map((c) => c.name), ['kaiju-2026-06-02.db', 'kaiju-2026-06-01.db']);
});

test('daily copies: a taken name gets -2 and the earlier file is not overwritten', async (t) => {
  const p = setup(t);
  mkdirSync(p.dir);
  writeFileSync(join(p.dir, 'kaiju-2026-06-01.db'), 'earlier');
  p.setTime('kaiju-2026-06-01.db', p.clock.at - 30 * HOUR);
  assert.deepEqual(await p.run(), ['kaiju-2026-06-01-2.db']);
  assert.equal(lstatSync(join(p.dir, 'kaiju-2026-06-01.db')).size, 'earlier'.length);
});

test('daily copies: a copy dated in the future does not stop copies, and does not cause one every hour', async (t) => {
  const p = setup(t);
  await p.run();
  p.setTime('kaiju-2026-06-01.db', p.clock.at + 72 * HOUR);
  assert.deepEqual(await p.run(), ['kaiju-2026-06-01-2.db']);
  p.clock.at += HOUR;
  assert.deepEqual(await p.run(), []);
});

test('daily copies: after 9 days 7 are kept', async (t) => {
  const p = setup(t);
  for (let day = 0; day < 9; day++) { await p.run(); p.clock.at += 24 * HOUR; }
  assert.deepEqual(readdirSync(p.dir).sort(), [3, 4, 5, 6, 7, 8, 9].map((d) => `kaiju-2026-06-0${d}.db`));
});

test('daily copies: the new copy is never removed, even when 7 others are dated later', async (t) => {
  const p = setup(t);
  for (let day = 0; day < 7; day++) { await p.run(); p.clock.at += 24 * HOUR; }
  p.clock.at -= 365 * 24 * HOUR;
  const made = await p.run();
  assert.equal(made.length, 1);
  assert.equal(p.copies.list().length, 7);
  assert.ok(p.copies.list().some((c) => c.name === made[0]));
});

test('daily copies: other files, links and folders are never listed or deleted', async (t) => {
  const p = setup(t);
  mkdirSync(p.dir);
  mkdirSync(join(p.dir, 'kaiju-2020-01-01-files'));
  mkdirSync(join(p.dir, 'kaiju-2020-01-02.db'));
  writeFileSync(join(p.dir, 'notes.txt'), 'mine');
  writeFileSync(join(p.dataDir, 'outside'), 'mine');
  symlinkSync(join(p.dataDir, 'outside'), join(p.dir, 'kaiju-2020-01-03.db'));
  const others = readdirSync(p.dir).sort();
  for (let day = 0; day < 9; day++) { await p.run(); p.clock.at += 24 * HOUR; }
  const left = readdirSync(p.dir);
  for (const name of others) assert.ok(left.includes(name), name);
  assert.equal(left.length, others.length + 7);
  assert.equal(p.copies.list().length, 7);
  assert.ok(p.copies.list().every((c) => c.name.startsWith('kaiju-2026-')));
});

test('daily copies: leftover reading files go in the first run only, and other files stay', async (t) => {
  const p = setup(t);
  mkdirSync(p.dir);
  const left = `.reading-${randomUUID()}.db`;
  for (const name of [left, `${left}-journal`, '.reading-x']) writeFileSync(join(p.dir, name), 'x');
  await p.run();
  assert.deepEqual(readdirSync(p.dir).sort(), ['.reading-x', 'kaiju-2026-06-01.db']);
  writeFileSync(join(p.dir, left), 'in use');
  p.clock.at += 24 * HOUR;
  await p.run();
  assert.ok(existsSync(join(p.dir, left)));
});

const plain = (text: string | null) => { assert.equal(text, COPY_FAILED); assert.doesNotMatch(text!, /\/|Error:/); };

test('daily copies: a failed copy keeps the older ones, leaves no half-made file and says so until one works', async (t) => {
  t.mock.method(console, 'error', () => {});
  const p = setup(t);
  await p.run();
  p.clock.at += 24 * HOUR;
  const real = p.db.prepare.bind(p.db);
  const broken = t.mock.method(p.db, 'prepare', (sql: string) => {
    if (!sql.startsWith('VACUUM')) return real(sql);
    return { run: (target: string) => { writeFileSync(target, 'half'); writeFileSync(`${target}-journal`, 'half'); throw new Error('database or disk is full'); } } as never;
  });
  await p.run();
  broken.mock.restore();
  assert.deepEqual(readdirSync(p.dir), ['kaiju-2026-06-01.db']);
  plain(p.copies.lastError());
  assert.deepEqual(await p.run(), ['kaiju-2026-06-02.db']);
  assert.equal(p.copies.lastError(), null);
});

test('daily copies: with 7 kept, the oldest go only once the new copy is complete', async (t) => {
  t.mock.method(console, 'error', () => {});
  const p = setup(t);
  for (let day = 0; day < 7; day++) { await p.run(); p.clock.at += 24 * HOUR; }
  const seven = readdirSync(p.dir).sort();
  assert.equal(seven.length, 7);
  const real = p.db.prepare.bind(p.db);
  // A full disk: the copy fails, and not one of the 7 earlier copies may be gone.
  const seenWhileCopying: string[][] = [];
  const full = t.mock.method(p.db, 'prepare', (sql: string) => {
    if (!sql.startsWith('VACUUM')) return real(sql);
    return { run: (target: string) => { seenWhileCopying.push(readdirSync(p.dir).filter((n) => n.endsWith('.db')).sort()); writeFileSync(target, 'half'); throw new Error('database or disk is full'); } } as never;
  });
  await p.run();
  full.mock.restore();
  assert.deepEqual(seenWhileCopying, [seven]);
  assert.deepEqual(readdirSync(p.dir).sort(), seven);
  plain(p.copies.lastError());
  // The disk has room again: while the copy is written all 7 are still there, and once it is complete the oldest goes.
  seenWhileCopying.length = 0;
  const watched = t.mock.method(p.db, 'prepare', (sql: string) => {
    if (!sql.startsWith('VACUUM')) return real(sql);
    const stmt = real(sql);
    return { run: (target: string) => { seenWhileCopying.push(readdirSync(p.dir).filter((n) => n.endsWith('.db')).sort()); return stmt.run(target); } } as never;
  });
  assert.deepEqual(await p.run(), ['kaiju-2026-06-08.db']);
  watched.mock.restore();
  assert.deepEqual(seenWhileCopying, [seven]);
  assert.deepEqual(readdirSync(p.dir).sort(), [...seven.slice(1), 'kaiju-2026-06-08.db']);
  assert.equal(p.copies.lastError(), null);
});

test('daily copies: a file where the folder should be is a plain failure', async (t) => {
  t.mock.method(console, 'error', () => {});
  const p = setup(t);
  writeFileSync(p.dir, 'in the way');
  await p.run();
  plain(p.copies.lastError());
  assert.deepEqual(p.copies.list(), []);
  rmSync(p.dir);
  await p.run();
  assert.equal(p.copies.lastError(), null);
  assert.equal(p.copies.list().length, 1);
});

test('daily copies: two runs at once make one copy', async (t) => {
  const p = setup(t);
  await Promise.all([p.copies.run(), p.copies.run()]);
  assert.deepEqual(readdirSync(p.dir), ['kaiju-2026-06-01.db']);
});
