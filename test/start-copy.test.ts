// Every way of starting Kaiju keeps a copy of older data before it opens it: `npm start`, `npm run set-password`,
// the Docker image, older data put into a folder Kaiju already used, and `npm run local` (which makes the copy only
// once). Nothing here uses the network or Docker: the commands are started from package.json and the Dockerfile.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { codeFingerprint, openDb } from '../server/db.ts';
import { Auth } from '../server/auth.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = 'correct horse battery';
const scripts = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts as Record<string, string>;

function folder(t: TestContext, name = 'kaiju-start-copy-'): string {
  const dir = mkdtempSync(join(tmpdir(), name));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The tables as the first Kaiju with access tokens made them: no token power level, no history.via. */
function oldData(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE entities (id TEXT PRIMARY KEY, project_id TEXT, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', prov TEXT NOT NULL DEFAULT '{}',
      flags TEXT NOT NULL DEFAULT '{}', approved TEXT, approved_at TEXT, sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE history (id TEXT PRIMARY KEY, project_id TEXT, entity_id TEXT, kind TEXT, action TEXT NOT NULL,
      summary TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, before TEXT, after TEXT);
    CREATE TABLE api_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, last_used TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    INSERT INTO entities (id, kind, title, created_at, updated_at) VALUES ('p1', 'project', 'Old project', 'then', 'then');
  `);
  new Auth(db).setPassword(PASSWORD);
  db.close();
}

const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const copiesIn = (dataDir: string) => {
  const dir = join(dataDir, 'pre-update-copies');
  return existsSync(dir) ? readdirSync(dir).sort().map((name) => join(dir, name)) : [];
};

/** The one copy in the folder, made before the data was brought up to date, with the old project in it. */
function assertOldCopy(dataDir: string) {
  const copies = copiesIn(dataDir);
  assert.equal(copies.length, 1, `one copy, not ${copies.length}`);
  assert.match(copies[0], /kaiju-[\dTZ-]+\.db$/);
  const kept = new DatabaseSync(copies[0], { readOnly: true });
  assert.ok(!columns(kept, 'api_tokens').includes('scope') && !columns(kept, 'history').includes('via'), 'copied before the data was changed');
  assert.equal((kept.prepare('SELECT title FROM entities').get() as { title: string }).title, 'Old project');
  kept.close();
  const live = new DatabaseSync(join(dataDir, 'kaiju.db'), { readOnly: true });
  assert.ok(columns(live, 'api_tokens').includes('scope') && columns(live, 'history').includes('via'), 'the data itself was brought up to date');
  live.close();
  return copies[0];
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** A command line from package.json or the Dockerfile, started with this Node. */
function nodeArgs(command: string[]): string[] {
  assert.equal(command[0], 'node', `${command.join(' ')} starts with node`);
  return command.slice(1);
}

interface Ended { listening: boolean; code: number | null; stdout: string; stderr: string }

/** Starts a command and stops it as soon as the server listens (or lets it end on its own). */
function run(args: string[], env: NodeJS.ProcessEnv, cwd = repo): Promise<Ended> {
  const clean = { ...process.env };
  for (const name of ['HOST', 'PORT', 'KAIJU_DATA', 'KAIJU_NEW_PASSWORD']) delete clean[name];
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', listening = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (!listening && stdout.includes('listening on ')) { listening = true; child.kill('SIGTERM'); }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => { clearTimeout(timer); done({ listening, code, stdout, stderr }); });
  });
}

const npmStart = async (dataDir: string) =>
  run(nodeArgs(scripts.start.split(' ')), { KAIJU_DATA: dataDir, HOST: '127.0.0.1', PORT: String(await freePort()) });

test('npm start keeps a copy of older data before opening it, once for this code', async (t) => {
  const dataDir = join(folder(t), 'data');
  oldData(join(dataDir, 'kaiju.db'));

  const first = await npmStart(dataDir);
  assert.ok(first.listening, first.stderr);
  const copy = assertOldCopy(dataDir);
  assert.ok(first.stderr.includes(`saved a safety copy of your data in ${copy} before opening it`), first.stderr);
  assert.equal(readFileSync(join(dataDir, 'code-fingerprint'), 'utf8').trim(), codeFingerprint());

  const second = await npmStart(dataDir);
  assert.ok(second.listening, second.stderr);
  assert.deepEqual(copiesIn(dataDir), [copy], 'the same code makes no second copy');
  assert.doesNotMatch(second.stderr, /safety copy/);
});

test('npm run set-password keeps a copy of older data before saving the password', async (t) => {
  const dataDir = join(folder(t), 'data');
  oldData(join(dataDir, 'kaiju.db'));
  const command = scripts['set-password'].split(' ');
  const result = await run(nodeArgs(command), { KAIJU_DATA: dataDir, KAIJU_NEW_PASSWORD: 'a brand new password' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, 'Password saved. All existing logins were signed out.\n', 'the command says what it always said');
  assert.match(result.stderr, /saved a safety copy of your data in .*pre-update-copies/);
  assertOldCopy(dataDir);
  const db = openDb(join(dataDir, 'kaiju.db'));
  assert.ok(new Auth(db).check('a brand new password'));
  db.close();
});

test('the Docker image keeps a copy when a newer image first opens the data in its volume', async (t) => {
  const dockerfile = readFileSync(join(repo, 'Dockerfile'), 'utf8');
  const cmd = JSON.parse(/^CMD\s+(\[.*\])\s*$/m.exec(dockerfile)![1]) as string[];
  const env = Object.fromEntries(/^ENV\s+(.*)$/m.exec(dockerfile)![1].split(/\s+/).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
  assert.equal(env.KAIJU_DATA, '/data');
  // /app as the image has it: server, shared and package.json, with the packages beside them.
  const app = join(folder(t), 'app');
  for (const part of ['server', 'shared', 'package.json']) cpSync(join(repo, part), join(app, part), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(app, 'node_modules'), 'dir');
  // The volume, last opened by an earlier image: its layout is current, so only the fingerprint says it is older.
  const volume = join(folder(t), 'volume');
  const db = openDb(join(volume, 'kaiju.db'));
  db.prepare("INSERT INTO entities (id, kind, title, created_at, updated_at) VALUES ('p1', 'project', 'In the volume', 'then', 'then')").run();
  db.close();
  writeFileSync(join(volume, 'code-fingerprint'), 'the earlier image\n');

  const result = await run(nodeArgs(cmd), { ...env, KAIJU_DATA: volume, HOST: '127.0.0.1', PORT: String(await freePort()) }, app);
  assert.ok(result.listening, result.stderr);
  const copies = copiesIn(volume);
  assert.equal(copies.length, 1);
  const kept = new DatabaseSync(copies[0], { readOnly: true });
  assert.equal((kept.prepare('SELECT title FROM entities').get() as { title: string }).title, 'In the volume');
  kept.close();
  assert.equal(readFileSync(join(volume, 'code-fingerprint'), 'utf8').trim(), codeFingerprint(app));
});

test('older data put into a folder this Kaiju already uses is copied before it is opened', async (t) => {
  const dataDir = join(folder(t), 'data');
  // A new folder: the data is made by this code, so there is nothing older to keep, on the first or second start.
  for (const start of ['first', 'second']) {
    const result = await npmStart(dataDir);
    assert.ok(result.listening, result.stderr);
    assert.deepEqual(copiesIn(dataDir), [], start);
  }
  assert.equal(readFileSync(join(dataDir, 'code-fingerprint'), 'utf8').trim(), codeFingerprint());
  // Someone puts an older database there: the fingerprint is this code's, but the data is not.
  rmSync(join(dataDir, 'kaiju.db'));
  oldData(join(dataDir, 'kaiju.db'));
  const result = await npmStart(dataDir);
  assert.ok(result.listening, result.stderr);
  assertOldCopy(dataDir);
});

test('after npm run local made the copy, the server it starts makes no second one', async (t) => {
  // A Kaiju folder with this server and shared code, so the server's fingerprint is the one npm run local uses.
  const root = join(folder(t), "Sam's Kaiju");
  for (const part of ['server', 'shared', 'package.json', 'package-lock.json']) cpSync(join(repo, part), join(root, part), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  const dataDir = join(root, 'data');
  oldData(join(dataDir, 'kaiju.db'));
  const port = await freePort();
  // The build step runs after the copy and before the server: taking the port there makes the real server open the
  // data and then stop at listening, so this test needs no way to stop it.
  let blocker: Server | undefined;
  t.after(() => { blocker?.close(); });
  const said: string[] = [];
  let message = '';
  const path: string = '../scripts/run-local.mjs';
  const { runLocal } = await import(path);
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port) };
  for (const name of ['HOST', 'KAIJU_DATA', 'KAIJU_NEW_PASSWORD']) delete env[name];
  const code: number = await runLocal({
    root, env,
    install: async () => {},
    build: async () => {
      blocker = createServer();
      await new Promise<void>((done) => blocker!.listen(port, '127.0.0.1', done));
    },
    say: (text: string) => said.push(text), complain: (text: string) => { message = text; },
  });
  assert.equal(code, 1, 'the server stopped at the taken port');
  assert.match(message, new RegExp(`Port ${port} is already in use`), message);
  const copy = assertOldCopy(dataDir);
  assert.equal(said.filter((line) => line.includes('safety copy')).length, 1, said.join('\n'));
  assert.ok(said.join('\n').includes(copy));
});

test('when the copy cannot be made, the server and set-password stop with a plain message and change nothing', async (t) => {
  for (const [name, start, stopped, again] of [
    ['npm start', npmStart, 'Kaiju did not start', 'start Kaiju again'],
    ['npm run set-password', (dataDir: string) => run(nodeArgs(scripts['set-password'].split(' ')), { KAIJU_DATA: dataDir, KAIJU_NEW_PASSWORD: 'a brand new password' }), 'No password was saved', 'run this command again'],
  ] as const) {
    const dataDir = join(folder(t), 'data');
    oldData(join(dataDir, 'kaiju.db'));
    writeFileSync(join(dataDir, 'pre-update-copies'), 'a file where the folder should be');
    const bytes = readFileSync(join(dataDir, 'kaiju.db'));
    const result = await start(dataDir);
    assert.equal(result.listening, false, name);
    assert.equal(result.code, 1, name);
    assert.ok(result.stderr.startsWith(`${stopped} and nothing was changed, because Kaiju could not make a safety copy of your data first: free up disk space, check that ${join(dataDir, 'pre-update-copies')} is a folder (not a file) that Kaiju may change, then ${again}.\n`), result.stderr);
    assert.doesNotMatch(result.stderr, /^\s+at |node:internal|Error:/m, name);
    assert.ok(readFileSync(join(dataDir, 'kaiju.db')).equals(bytes), `${name} changed the data`);
    assert.deepEqual(readdirSync(dataDir).sort(), ['kaiju.db', 'pre-update-copies'], 'no fingerprint and no partial file');
  }
});

test('a damaged database stops the server with a plain message and stays as it is', async (t) => {
  const dataDir = join(folder(t), 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'kaiju.db'), 'this is not a database'.repeat(100));
  const bytes = readFileSync(join(dataDir, 'kaiju.db'));
  const result = await npmStart(dataDir);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^Kaiju did not start: Kaiju could not open its data file .*kaiju\.db\. Nothing was changed\..*then start Kaiju again\.$/m);
  assert.doesNotMatch(result.stderr, /^\s+at |node:internal|Error:/m);
  assert.ok(readFileSync(join(dataDir, 'kaiju.db')).equals(bytes));
  assert.deepEqual(copiesIn(dataDir), []);
});
