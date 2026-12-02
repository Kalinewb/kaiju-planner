// A database that another program holds for a moment: Kaiju waits instead of failing, and after the wait it says so in plain words.
// The lock is held by a separate process (node:sqlite blocks its thread), in a temporary database, never in data/.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, isBusy, BUSY_MS, BUSY_WORDS } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const cli = fileURLToPath(new URL('../server/cli.ts', import.meta.url));
const freePort = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, () => { const { port } = s.address() as AddressInfo; s.close(() => ok(port)); });
});
const folders: string[] = [];
const children: ChildProcess[] = [];
after(() => {
  for (const c of children) c.kill('SIGKILL'); // even when an assertion failed
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

/** A temporary data folder with a database that already has a password and one access token. */
function data() {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-busy-'));
  folders.push(dir);
  const file = join(dir, 'kaiju.db');
  const db = openDb(file);
  new Auth(db).setPassword('correct horse battery');
  const token = new ApiTokens(db).create('busy test', 'full') as { token: string };
  db.close();
  return { dir, file, token: token.token };
}

/** Starts a process that takes an exclusive lock and says "locked". `ms` releases it after that long; without it, it holds until killed. */
async function lock(file: string, ms?: number) {
  const code = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    process.stdout.write('locked\\n');
    const ms = process.argv[2];
    if (ms) setTimeout(() => { db.exec('COMMIT'); process.stdout.write('released\\n'); process.exit(0); }, Number(ms));
    else setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', code, file, ...(ms ? [String(ms)] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  let seen = '';
  const waiters: [string, () => void][] = [];
  child.stdout.on('data', (d) => { seen += d; for (const w of [...waiters]) if (seen.includes(w[0])) { waiters.splice(waiters.indexOf(w), 1); w[1](); } });
  const said = (word: string) => new Promise<void>((ok, fail) => {
    if (seen.includes(word)) return ok();
    waiters.push([word, ok]);
    child.once('exit', () => { if (!seen.includes(word)) fail(new Error(`the lock holder ended without saying ${word}`)); });
  });
  await said('locked');
  return { said, stop: () => child.kill('SIGKILL') };
}

test('the default wait is about 5 seconds, set before anything else runs', () => {
  assert.equal(BUSY_MS, 5000);
  const db = openDb(':memory:');
  assert.equal((db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 5000);
  db.close();
  const short = openDb(':memory:', 250);
  assert.equal((short.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 250);
  short.close();
});

test('opening and writing wait for a lock that is let go after about a second', async () => {
  const { file } = data();
  const holder = await lock(file, 1000);
  const db = openDb(file); // opening reads and may write the layout, so it has to wait
  await holder.said('released'); // it can only have finished after the lock was gone
  db.prepare("INSERT INTO settings (key, value) VALUES ('busy-test', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  db.close();

  const again = await lock(file, 1000);
  const open = openDb(file);
  const writing = await lock(file, 1000); // taken after opening: the write itself has to wait
  open.prepare("UPDATE settings SET value = '2' WHERE key = 'busy-test'").run();
  await writing.said('released');
  open.close();
  again.stop();
});

test('a lock that outlasts the wait: the API says 503 in plain words, then works again', async () => {
  const { file, token } = data();
  const db = openDb(file, 300);
  const app = createApp({ store: new Store(db), auth: new Auth(db), trustProxy: true });
  const call = (method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await call('GET', '/api/entities')).status, 200);
  const holder = await lock(file);
  for (const [method, path, body] of [['GET', '/api/entities'], ['POST', '/api/tokens', { name: 'another', scope: 'drafts' }]] as const) {
    const r = await call(method, path, body);
    assert.equal(r.status, 503, `${method} ${path}`);
    const json = await r.json() as { error: string };
    assert.equal(json.error, BUSY_WORDS);
    assert.match(json.error, /busy saving.*try again/i);
    assert.doesNotMatch(json.error, /locked|sqlite|something went wrong/i);
  }
  holder.stop();
  await new Promise((ok) => setTimeout(ok, 100)); // the process has ended
  assert.equal((await call('GET', '/api/entities')).status, 200);
  db.close();
});

test('isBusy knows a lock error and nothing else', async () => {
  const { file } = data();
  const holder = await lock(file);
  assert.equal(isBusy(new Error('x')), false);
  assert.equal(isBusy(null), false);
  assert.throws(() => openDb(file, 0), (e) => isBusy(e));
  holder.stop();
});

test('set-password after the wait prints a plain sentence, exits non-zero and shows no stack trace', async () => {
  const { dir, file } = data();
  const holder = await lock(file);
  const out = spawnSync(process.execPath, [cli, 'set-password'], { env: { ...process.env, KAIJU_DATA: dir, KAIJU_NEW_PASSWORD: 'another long password' }, encoding: 'utf8', timeout: 60000 });
  holder.stop();
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /No password was saved/);
  assert.match(out.stderr, /busy saving/);
  assert.match(out.stderr, /try again|run this command again/i);
  assert.doesNotMatch(out.stderr, /database is locked|\n\s+at |SQLITE|ERR_/);
});

// `npm run local` (scripts/run-local.mjs) tells a busy database apart from a damaged one.
const runLocalPath: string = '../scripts/run-local.mjs';
const { runLocal, chooseSteps } = await import(runLocalPath);

test('npm run local with a busy database says to wait and start again, not that the file is damaged', async () => {
  const { dir, file } = data();
  const root = join(dir, 'kaiju-folder');
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'server', 'index.ts'), 'export const a = 1;');
  mkdirSync(join(root, 'data'));
  renameSync(file, join(root, 'data', 'kaiju.db'));
  const holder = await lock(join(root, 'data', 'kaiju.db'));
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(await freePort()) };
  for (const name of ['HOST', 'KAIJU_DATA', 'KAIJU_NEW_PASSWORD']) delete env[name];
  let message = '';
  const code: number = await runLocal({ root, env, install: async () => {}, build: async () => {}, say: () => {}, complain: (text: string) => { message = text; } });
  holder.stop();
  assert.notEqual(code, 0);
  assert.match(message, /busy saving/);
  assert.match(message, /nothing was changed/i);
  assert.doesNotMatch(message, /damaged|could not open/i);
});

test('the check for a password in npm run local says to wait when the database is busy', async () => {
  const { dir, file } = data();
  const holder = await lock(file);
  await assert.rejects(chooseSteps({ root: fileURLToPath(new URL('..', import.meta.url)), dataDir: dir }), (e: Error) => {
    assert.match(e.message, /busy saving/);
    assert.doesNotMatch(e.message, /damaged|could not open/i);
    return true;
  });
  holder.stop();
});
