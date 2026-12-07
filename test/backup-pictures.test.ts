import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy, PICTURES_NOT_COPIED } from '../server/backup.ts';
import { api } from '../web/src/api.ts';
import { importFailed } from '../web/src/import-message.ts';

const realFetch = globalThis.fetch;
const made: string[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp() { const dir = mkdtempSync(join(tmpdir(), 'kaiju-')); made.push(dir); return dir; }

function planner() {
  const dataDir = temp();
  const filesDir = join(dataDir, 'files');
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  store.create({ kind: 'project', data: { name: 'Demo' } });
  const copy = () => safetyCopy(db, dataDir, filesDir);
  const copies = () => readdirSync(join(dataDir, 'pre-import-copies')).sort();
  return { dataDir, filesDir, db, store, copy, copies };
}

const picturesOf = (databaseCopy: string) => databaseCopy.replace(/\.db$/, '-files');

function projectsIn(databaseCopy: string): number {
  const db = new DatabaseSync(databaseCopy, { readOnly: true });
  try { return Number((db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'project'").get() as { n: number }).n); } finally { db.close(); }
}

test('backup pictures: the copy holds the database and every uploaded file beside it', () => {
  const p = planner();
  mkdirSync(join(p.filesDir, 'inner'), { recursive: true });
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
  writeFileSync(join(p.filesDir, 'one'), bytes);
  writeFileSync(join(p.filesDir, 'inner', 'two'), 'second');
  const at = p.copy();
  assert.equal(projectsIn(at), 1);
  assert.deepEqual(readFileSync(join(picturesOf(at), 'one')), bytes);
  assert.equal(readFileSync(join(picturesOf(at), 'inner', 'two'), 'utf8'), 'second');
  assert.deepEqual(p.copies(), [basename(at), basename(picturesOf(at))].sort());
});

test('backup pictures: nothing uploaded yet means a database copy only', () => {
  const p = planner();
  const at = p.copy();
  assert.equal(projectsIn(at), 1);
  assert.deepEqual(p.copies(), [basename(at)]);
});

test('backup pictures: a later copy never overwrites an earlier one', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-02T03:04:05.006Z') });
  const p = planner();
  mkdirSync(p.filesDir);
  writeFileSync(join(p.filesDir, 'one'), 'first');
  const a = p.copy();
  writeFileSync(join(p.filesDir, 'one'), 'changed');
  const b = p.copy();
  assert.notEqual(a, b);
  assert.equal(readFileSync(join(picturesOf(a), 'one'), 'utf8'), 'first');
  assert.equal(readFileSync(join(picturesOf(b), 'one'), 'utf8'), 'changed');
});

test('backup pictures: a name taken by anything, even a folder or a dead link alone, is skipped', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-02T03:04:05.006Z') });
  const p = planner();
  const dir = join(p.dataDir, 'pre-import-copies');
  const base = 'kaiju-2026-01-02T03-04-05-006Z';
  mkdirSync(join(dir, `${base}-files`), { recursive: true });
  writeFileSync(join(dir, `${base}-files`, 'keep'), 'old');
  mkdirSync(join(dir, `${base}-2-files.incomplete`));
  const outside = join(temp(), 'not-there');
  symlinkSync(outside, join(dir, `${base}-3.db`));
  mkdirSync(p.filesDir);
  writeFileSync(join(p.filesDir, 'one'), 'new');
  const at = p.copy();
  assert.equal(basename(at), `${base}-4.db`);
  assert.deepEqual(readdirSync(join(dir, `${base}-files`)), ['keep']);
  assert.ok(!existsSync(outside));
});

test('backup pictures: links inside the pictures folder are not followed', () => {
  const p = planner();
  const outside = temp();
  writeFileSync(join(outside, 'secret'), 'not yours');
  mkdirSync(p.filesDir);
  writeFileSync(join(p.filesDir, 'one'), 'mine');
  symlinkSync(join(outside, 'secret'), join(p.filesDir, 'file-link'));
  symlinkSync(outside, join(p.filesDir, 'folder-link'));
  symlinkSync(join(outside, 'gone'), join(p.filesDir, 'dead-link'));
  assert.deepEqual(readdirSync(picturesOf(p.copy())), ['one']);
});

/** The web app talking to a real, logged-in server that makes real safety copies. */
async function importThrough(p: ReturnType<typeof planner>) {
  const auth = new Auth(p.db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store: p.store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: p.filesDir, safetyCopy: p.copy });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  return api.importFile(p.store.export());
}

/** The import must be refused in plain words, change nothing, and leave only a usable database copy. */
async function refused(t: import('node:test').TestContext, p: ReturnType<typeof planner>) {
  t.mock.method(console, 'error', () => {});
  const before = p.store.export().entities;
  await assert.rejects(importThrough(p), (e) => {
    assert.equal(importFailed(e), `Could not import the file. ${PICTURES_NOT_COPIED}`);
    return true;
  });
  assert.deepEqual(p.store.export().entities, before);
  const left = p.copies();
  assert.equal(left.length, 1);
  assert.match(left[0], /\.db$/);
  assert.equal(projectsIn(join(p.dataDir, 'pre-import-copies', left[0])), 1);
}

test('backup pictures: an import makes both copies first', async () => {
  const p = planner();
  mkdirSync(p.filesDir);
  writeFileSync(join(p.filesDir, 'one'), 'mine');
  const r = await importThrough(p);
  assert.equal(projectsIn(r.safetyCopy!), 1);
  assert.equal(readFileSync(join(picturesOf(r.safetyCopy!), 'one'), 'utf8'), 'mine');
  assert.equal(p.store.list({ kind: 'project' }).length, 2);
});

test('backup pictures: a file where the pictures folder should be stops the import', async (t) => {
  const p = planner();
  writeFileSync(p.filesDir, 'not a folder');
  await refused(t, p);
});

test('backup pictures: a pictures folder that is a link is not followed, and stops the import', async (t) => {
  const p = planner();
  const outside = temp();
  writeFileSync(join(outside, 'secret'), 'not yours');
  symlinkSync(outside, p.filesDir);
  await refused(t, p);
});

test('backup pictures: a copy that fails halfway stops the import and leaves no half folder', async (t) => {
  const p = planner();
  mkdirSync(p.filesDir);
  writeFileSync(join(p.filesDir, 'a-readable'), 'fine');
  writeFileSync(join(p.filesDir, 'b-locked'), 'locked');
  // The second file cannot be copied. Staged in node:fs, because file permissions do not stop root.
  const copyFile = fs.copyFileSync;
  let copiedBefore = false;
  const mock = t.mock.method(fs, 'copyFileSync', (from: string, to: string, mode?: number) => {
    if (basename(from) !== 'b-locked') return copyFile(from, to, mode);
    copiedBefore = existsSync(join(to, '..', 'a-readable'));
    throw Object.assign(new Error('EACCES: stopped by the test'), { code: 'EACCES' });
  });
  syncBuiltinESMExports(); // server/backup.ts imports copyFileSync by name
  try { await refused(t, p); } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(copiedBefore, 'the copy failed before it was halfway');
  assert.equal(readFileSync(join(p.filesDir, 'a-readable'), 'utf8'), 'fine');
});

test('backup pictures: the running server copies the pictures in its data folder', () => {
  const dataDir = temp();
  mkdirSync(join(dataDir, 'files'));
  writeFileSync(join(dataDir, 'files', 'one'), 'mine');
  const server = new URL('../server/index.ts', import.meta.url).href;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const { safetyCopy } = await import(${JSON.stringify(server)}); process.stdout.write('\\n' + safetyCopy()); process.exit(0);`],
    { env: { ...process.env, KAIJU_DATA: dataDir, PORT: '0', HOST: '127.0.0.1', KAIJU_COMMIT: 'test' }, encoding: 'utf8', timeout: 20000 });
  const at = out.trim().split('\n').at(-1)!;
  assert.equal(readFileSync(join(picturesOf(at), 'one'), 'utf8'), 'mine');
});
