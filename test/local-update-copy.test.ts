// `npm run local` keeps a copy of the data before code that has not seen it opens it.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Auth } from '../server/auth.ts';

// Nothing here uses the network, installs packages or builds: those two steps are replaced, and the Kaiju folder
// is a temporary one whose server stops as soon as it runs.
const path: string = '../scripts/run-local.mjs';
const { runLocal } = await import(path);

function put(root: string, file: string, content: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

/** A Kaiju folder. The apostrophe makes sure a quote in the path is handled. */
function kaiju(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'kaiju-update-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "Sam's Kaiju"), dataDir = join(root, 'data');
  const module = (file: string) => JSON.stringify(new URL(`../server/${file}`, import.meta.url).href);
  put(root, 'server/index.ts', `console.log('listening on test'); process.kill(process.pid, 'SIGTERM'); setInterval(() => {}, 1000);`);
  put(root, 'server/cli.ts', `
    const { openDb } = await import(${module('db.ts')});
    const { Auth } = await import(${module('auth.ts')});
    const db = openDb(${JSON.stringify(join(dataDir, 'kaiju.db'))});
    new Auth(db).setPassword('correct horse battery');
    db.close();`);
  put(root, 'shared/schema.ts', 'export const a = 1;');
  return { root, dataDir, file: join(dataDir, 'kaiju.db'), copies: join(dataDir, 'pre-update-copies') };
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
    INSERT INTO history (id, action, summary, actor, at) VALUES ('h1', 'create', 'Made it', 'owner', 'then');
    INSERT INTO api_tokens (id, name, token_hash, created_at) VALUES ('t1', 'Laptop', 'hash', 'then');
  `);
  new Auth(db).setPassword('correct horse battery');
  db.close();
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

async function run(root: string) {
  const said: string[] = [], steps: string[] = [];
  let message = '';
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(await freePort()) };
  for (const name of ['HOST', 'KAIJU_DATA', 'KAIJU_NEW_PASSWORD']) delete env[name];
  const code: number = await runLocal({
    root, env,
    install: async () => { steps.push('install'); }, build: async () => { steps.push('build'); },
    say: (text: string) => said.push(text), complain: (text: string) => { message = text; },
  });
  return { code, said: said.join('\n'), steps, message };
}

const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const copiesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : []);

/** The log file a message points to. */
function details(t: TestContext, message: string): string {
  const log = /Full details are in (.+)$/m.exec(message)![1].trim();
  t.after(() => rmSync(dirname(log), { recursive: true, force: true }));
  return readFileSync(log, 'utf8');
}

test('old data is copied before it is changed, once for each change of the code', async (t) => {
  const { root, file, copies } = kaiju(t);
  oldData(file);

  const first = await run(root);
  assert.equal(first.code, 0, first.message);
  const [name, ...more] = copiesIn(copies);
  assert.deepEqual(more, []);
  assert.match(name, /^kaiju-[\dTZ-]+\.db$/);
  const copy = join(copies, name);
  assert.ok(first.said.includes(`saved a safety copy of your data in ${copy} before opening it`), first.said);
  const kept = new DatabaseSync(copy, { readOnly: true });
  assert.ok(!columns(kept, 'api_tokens').includes('scope'), 'copied before the token power level was added');
  assert.ok(!columns(kept, 'history').includes('via'), 'copied before history.via was added');
  for (const table of ['entities', 'history', 'api_tokens']) assert.equal(kept.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 1);
  assert.equal(kept.prepare('SELECT title FROM entities').get()!.title, 'Old project');
  kept.close();
  const live = new DatabaseSync(file, { readOnly: true });
  assert.ok(columns(live, 'api_tokens').includes('scope') && columns(live, 'history').includes('via'), 'the data itself was brought up to date');
  live.close();
  const bytes = readFileSync(copy);

  const second = await run(root);
  assert.equal(second.code, 0, second.message);
  assert.deepEqual(copiesIn(copies), [name], 'unchanged code makes no new copy');
  assert.doesNotMatch(second.said, /safety copy/);

  for (const [changed, count] of [['server/index.ts', 2], ['shared/schema.ts', 3], ['server/new/part.ts', 4]] as const) {
    put(root, changed, `${existsSync(join(root, changed)) ? readFileSync(join(root, changed), 'utf8') : ''}\n// newer`);
    assert.equal((await run(root)).code, 0);
    assert.equal(copiesIn(copies).length, count, changed);
    assert.ok(readFileSync(copy).equals(bytes), 'the first copy is untouched');
  }
});

test('two copies made in the same moment do not overwrite each other', async (t) => {
  const { root, file, copies } = kaiju(t);
  oldData(file);
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  assert.equal((await run(root)).code, 0);
  const first = readFileSync(join(copies, copiesIn(copies)[0]));
  put(root, 'shared/schema.ts', 'export const a = 2;');
  assert.equal((await run(root)).code, 0);
  assert.deepEqual(copiesIn(copies), ['kaiju-1970-01-01T00-00-00-000Z-2.db', 'kaiju-1970-01-01T00-00-00-000Z.db']);
  assert.ok(readFileSync(join(copies, 'kaiju-1970-01-01T00-00-00-000Z.db')).equals(first));
});

test('a new data folder makes no copy, on the first or the second start', async (t) => {
  const { root, file, copies } = kaiju(t);
  for (const start of ['first', 'second']) {
    const result = await run(root);
    assert.equal(result.code, 0, result.message);
    assert.ok(existsSync(file));
    assert.equal(existsSync(copies), false, start);
    assert.doesNotMatch(result.said, /safety copy/);
  }
});

test('when the copy cannot be made, the data is not opened and Kaiju does not start', async (t) => {
  const { root, dataDir, file, copies } = kaiju(t);
  oldData(file);
  writeFileSync(copies, 'a file where the folder should be');
  const bytes = readFileSync(file);
  const result = await run(root);
  assert.equal(result.code, 1);
  assert.match(result.message, /did not start and nothing was changed.*could not make a safety copy.*free up disk space.*pre-update-copies is a folder.*run npm run local again/);
  assert.doesNotMatch(result.message, /^\s+at |node:internal|Error:/m);
  assert.match(details(t, result.message), /EEXIST|ENOTDIR/);
  assert.deepEqual(result.steps, []);
  assert.ok(readFileSync(file).equals(bytes), 'the database changed');
  assert.deepEqual(readdirSync(dataDir).sort(), ['kaiju.db', 'pre-update-copies'], 'no fingerprint and no partial file');

  // With the way clear again, the copy is made after all.
  rmSync(copies);
  assert.equal((await run(root)).code, 0);
  assert.equal(copiesIn(copies).length, 1);
});

test('a damaged database keeps its own message and stays as it is', async (t) => {
  const notADatabase = (file: string) => put(dirname(file), 'kaiju.db', 'this is not a database'.repeat(100));
  // Opens, but a later part is unreadable, so it fails only while it is being copied.
  const brokenInside = (file: string) => {
    oldData(file);
    const db = new DatabaseSync(file);
    const insert = db.prepare("INSERT INTO entities (id, kind, title, created_at, updated_at) VALUES (?, 'task', ?, 'then', 'then')");
    for (let i = 0; i < 200; i++) insert.run(`e${i}`, 'x'.repeat(500));
    db.close();
    const bytes = readFileSync(file);
    bytes.fill(0xff, bytes.length - 3 * 4096);
    writeFileSync(file, bytes);
  };
  for (const damage of [notADatabase, brokenInside]) {
    const { root, dataDir, file, copies } = kaiju(t);
    damage(file);
    const bytes = readFileSync(file);
    const result = await run(root);
    assert.equal(result.code, 1, damage.name);
    assert.match(result.message, /could not open its data file.*Nothing was changed.*run npm run local again/);
    assert.match(details(t, result.message), /not a database|malformed/);
    assert.deepEqual(result.steps, []);
    assert.ok(readFileSync(file).equals(bytes), 'the database changed');
    assert.deepEqual(copiesIn(copies), [], 'no half-written copy');
    assert.equal(existsSync(join(dataDir, 'code-fingerprint')), false);
  }
});
