import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy, DATABASE_NOT_COPIED } from '../server/backup.ts';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-')); made.push(dataDir);
  const filesDir = join(dataDir, 'files');
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  store.create({ kind: 'project', data: { name: 'Demo' } });
  return { dataDir, filesDir, db, store, copies: () => readdirSync(join(dataDir, 'pre-import-copies')).sort() };
}

test('backup database: a plain file where the copies folder belongs gives the plain message and changes nothing', async (t) => {
  t.mock.method(console, 'error', () => {});
  const p = planner();
  writeFileSync(join(p.dataDir, 'pre-import-copies'), 'not a folder');
  const auth = new Auth(p.db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store: p.store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: p.filesDir, safetyCopy: () => safetyCopy(p.db, p.dataDir, p.filesDir) });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const before = p.store.export().entities;
  const res = await app.request('/api/import', { method: 'POST', headers: { 'content-type': 'application/json', ...from, cookie }, body: JSON.stringify(p.store.export()) });
  assert.equal(res.status, 500);
  assert.equal((await res.json() as { error: string }).error, DATABASE_NOT_COPIED);
  assert.deepEqual(p.store.export().entities, before);
  assert.equal(readFileSync(join(p.dataDir, 'pre-import-copies'), 'utf8'), 'not a folder');
});

test('backup database: a full disk leaves no .db and no unfinished file, and an earlier copy is untouched', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const p = planner();
  const dir = join(p.dataDir, 'pre-import-copies');
  mkdirSync(dir);
  const earlier = Buffer.from([1, 2, 3, 250, 0, 7]);
  writeFileSync(join(dir, 'kaiju-earlier.db'), earlier);
  const full = { exec(sql: string) {
    const target = /VACUUM INTO '(.*)'/.exec(sql)![1];
    writeFileSync(target, 'half');
    throw new Error('database or disk is full');
  } } as unknown as DatabaseSync;
  assert.throws(() => safetyCopy(full, p.dataDir, p.filesDir), (e: Error) => e.message === DATABASE_NOT_COPIED);
  assert.deepEqual(p.copies(), ['kaiju-earlier.db']);
  assert.deepEqual(readFileSync(join(dir, 'kaiju-earlier.db')), earlier);
  assert.equal(errors.mock.callCount() > 0, true);
});

test('backup database: a successful copy only ever has the final .db name', () => {
  const p = planner();
  const at = safetyCopy(p.db, p.dataDir, p.filesDir);
  assert.match(at, /\.db$/);
  assert.equal(p.copies().length, 1);
  assert.equal(p.copies()[0].endsWith('.db'), true);
});

test('backup database: an unfinished file from earlier counts as taken and is never overwritten', () => {
  const p = planner();
  const dir = join(p.dataDir, 'pre-import-copies');
  mkdirSync(dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // The name a copy made right now would use, if the clock has not moved on.
  writeFileSync(join(dir, `kaiju-${stamp}.db.incomplete`), 'left by someone');
  writeFileSync(join(dir, `kaiju-${stamp}-2.db.incomplete`), 'left by someone');
  safetyCopy(p.db, p.dataDir, p.filesDir);
  for (const name of p.copies().filter((n) => n.endsWith('.incomplete'))) assert.equal(readFileSync(join(dir, name), 'utf8'), 'left by someone');
});
