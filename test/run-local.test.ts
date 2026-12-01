import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.ts';
import { Auth } from '../server/auth.ts';

// Nothing here uses the network, installs packages or builds: those two steps are replaced.
const path: string = '../scripts/run-local.mjs';
const { chooseSteps, needsInstall, npmCommand, runLocal, settingsFrom } = await import(path);
const script = fileURLToPath(new URL(path, import.meta.url));
const PASSWORD = 'correct horse battery';

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-local-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(root: string, file: string, content: unknown) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
}
const lock = (root: string) => put(root, 'package-lock.json', {
  packages: {
    '': { name: 'x' },
    'node_modules/hono': { version: '4.0.0' },
    'node_modules/vite': { version: '7.0.0', dev: true },
    'node_modules/@x/other-computer': { version: '1.0.0', optional: true, os: ['nothing'] },
  },
});
function installed(root: string) {
  put(root, 'node_modules/.package-lock.json', {});
  put(root, 'node_modules/hono/package.json', { version: '4.0.0' });
  put(root, 'node_modules/vite/package.json', { version: '7.0.0' });
}
function withPassword(dataDir: string) {
  const db = openDb(join(dataDir, 'kaiju.db'));
  new Auth(db).setPassword(PASSWORD);
  db.close();
}

async function listen(port = 0): Promise<Server> {
  const server = createServer((socket) => socket.destroy());
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
async function freePort(): Promise<number> {
  const server = await listen();
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** The environment of someone who set nothing but what is given. */
function cleanEnv(set: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name === 'HOST' || name === 'PORT' || name.startsWith('KAIJU_')) delete env[name];
  return { ...env, ...set };
}

/** The command in its own process, with the install and build steps replaced. */
const replaced = ['--input-type=module', '-e', `
  const { runLocal } = await import(${JSON.stringify(new URL(path, import.meta.url).href)});
  process.exitCode = await runLocal({ install: async () => console.log('INSTALL RAN'), build: async () => console.log('BUILD RAN') });
`];

function start(t: TestContext, env: Record<string, string>, args: string[] = replaced) {
  const child = spawn(process.execPath, args, { env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const ended = new Promise<number | null>((done) => child.on('close', (code) => done(code)));
  t.after(async () => { child.kill('SIGTERM'); await ended; });
  const until = async (text: string) => {
    for (let i = 0; i < 600; i++) {
      if (output.includes(text)) return;
      if (child.exitCode !== null) break;
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.fail(`"${text}" never appeared:\n${output}`);
  };
  return { child, ended, until, output: () => output };
}

const noStack = (output: string) => assert.doesNotMatch(output, /^\s+at |node:internal|Error:/m);

test('a fresh folder installs, builds, asks for a password and starts', async (t) => {
  const root = folder(t);
  lock(root);
  assert.deepEqual(await chooseSteps({ root, dataDir: join(root, 'data') }), ['install', 'build', 'password', 'start']);
  assert.equal(existsSync(join(root, 'data')), false, 'looking does not create anything');
});

test('a ready folder only builds and starts', async (t) => {
  const root = folder(t), dataDir = join(root, 'data');
  lock(root);
  installed(root);
  withPassword(dataDir);
  assert.deepEqual(await chooseSteps({ root, dataDir }), ['build', 'start']);
});

test('data without a password is asked for one', async (t) => {
  const root = folder(t), dataDir = join(root, 'data');
  lock(root);
  installed(root);
  openDb(join(dataDir, 'kaiju.db')).close();
  assert.deepEqual(await chooseSteps({ root, dataDir }), ['build', 'password', 'start']);
});

test('packages are installed again when unfinished, missing or older than package-lock.json', (t) => {
  const root = folder(t);
  lock(root);
  installed(root);
  assert.equal(needsInstall(root), false, 'a package for another kind of computer is not looked for');
  put(root, 'node_modules/hono/package.json', { version: '3.9.0' });
  assert.equal(needsInstall(root), true, 'an older version');
  installed(root);
  rmSync(join(root, 'node_modules/vite'), { recursive: true });
  assert.equal(needsInstall(root), true, 'a development package left out');
  installed(root);
  rmSync(join(root, 'node_modules/.package-lock.json'));
  assert.equal(needsInstall(root), true, 'an install that never finished');
});

test('only this computer by default; HOST, PORT and KAIJU_DATA win', (t) => {
  const root = folder(t);
  assert.deepEqual(settingsFrom({}, root), { host: '127.0.0.1', port: 3210, dataDir: join(root, 'data') });
  const other = join(root, 'elsewhere');
  assert.deepEqual(settingsFrom({ HOST: '0.0.0.0', PORT: '4000', KAIJU_DATA: other }, root), { host: '0.0.0.0', port: 4000, dataDir: other });
});

test('npm is started through Node where npm says where it is, and through the shell on Windows otherwise', () => {
  const cli = join('some folder', 'npm-cli.js');
  assert.deepEqual(npmCommand(['ci'], { npm_execpath: cli }, 'win32'), { file: process.execPath, args: [cli, 'ci'], shell: false });
  assert.deepEqual(npmCommand(['run', 'build'], {}, 'win32'), { file: 'npm run build', args: [], shell: true });
  assert.deepEqual(npmCommand(['ci'], { npm_execpath: join('x', 'yarn.js') }, 'linux'), { file: 'npm', args: ['ci'], shell: false });
});

test('the command starts Kaiju on 127.0.0.1, and a second start keeps the password and records', async (t) => {
  const dataDir = join(folder(t), 'data'), port = await freePort(), url = `http://127.0.0.1:${port}`;
  const login = (password: string) => fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });

  // The first password offered is too short, so the command asks again and reads the next one typed.
  const first = start(t, { KAIJU_DATA: dataDir, PORT: String(port), KAIJU_NEW_PASSWORD: 'short' });
  first.child.stdin.end(`${PASSWORD}\n`);
  await first.until('To stop Kaiju');
  assert.match(first.output(), /too short: it needs at least 12 characters/);
  assert.match(first.output(), /BUILD RAN/);
  assert.doesNotMatch(first.output(), /INSTALL RAN/);
  assert.ok(first.output().includes(`Open this address in your browser: ${url}`));
  assert.match(first.output(), /Only this computer can open it/);
  assert.ok(first.output().includes(dataDir));
  assert.equal((await (await fetch(`${url}/api/health`)).json()).ok, true);
  const signedIn = await login(PASSWORD);
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie')!.split(';')[0];
  const made = await fetch(`${url}/api/entities`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ kind: 'project', data: { name: 'Kept project' } }) });
  assert.equal(made.status, 201);
  first.child.kill('SIGINT');
  assert.equal(await first.ended, 0, first.output());
  assert.match(first.output(), /Kaiju has stopped/);
  await assert.rejects(new Promise((done, fail) => { const s = connect(port, '127.0.0.1', () => { s.destroy(); done(true); }); s.on('error', fail); }), 'the server stopped too');

  const second = start(t, { KAIJU_DATA: dataDir, PORT: String(port), KAIJU_NEW_PASSWORD: 'a different password' });
  await second.until('To stop Kaiju');
  assert.doesNotMatch(second.output(), /Choose a password|Password saved/);
  assert.equal((await login('a different password')).status, 401);
  const again = await login(PASSWORD);
  assert.equal(again.status, 200);
  const list = await (await fetch(`${url}/api/entities?kind=project`, { headers: { cookie: again.headers.get('set-cookie')!.split(';')[0] } })).json();
  assert.match(JSON.stringify(list), /Kept project/);
  second.child.kill('SIGTERM');
  assert.equal(await second.ended, 0, second.output());
});

test('leaving the password prompt stops with a plain message', async (t) => {
  const dataDir = join(folder(t), 'data');
  const run = start(t, { KAIJU_DATA: dataDir, PORT: String(await freePort()) });
  run.child.stdin.end();
  assert.equal(await run.ended, 1);
  assert.match(run.output(), /No password was saved.*Run npm run local again/);
  noStack(run.output());
});

/** The log file a message points to. */
function details(t: TestContext, message: string): string {
  const log = /Full details are in (.+)$/m.exec(message)![1].trim();
  t.after(() => rmSync(dirname(log), { recursive: true, force: true }));
  return readFileSync(log, 'utf8');
}

test('a data folder that cannot be used is not reported as a left password prompt', async (t) => {
  const dataDir = join(folder(t), 'data');
  writeFileSync(dataDir, 'a file where the folder should be');
  const run = start(t, { KAIJU_DATA: dataDir, PORT: String(await freePort()) });
  run.child.stdin.end(`${PASSWORD}\n`);
  assert.equal(await run.ended, 1);
  assert.match(run.output(), /could not save your password.*is a folder \(not a file\).*disk is not full.*run npm run local again/);
  assert.ok(run.output().includes(dataDir));
  assert.doesNotMatch(run.output(), /No password was saved/);
  noStack(run.output());
  assert.match(details(t, run.output()), /EEXIST|ENOTDIR/);
});

test('a damaged data file is explained, left as it is, and its details kept in a file', async (t) => {
  const root = folder(t), dataDir = join(root, 'data'), damaged = 'this is not a database'.repeat(100);
  lock(root);
  put(root, 'data/kaiju.db', damaged);
  let message = '';
  const code = await runLocal({
    root, env: cleanEnv({ PORT: String(await freePort()) }),
    install: async () => assert.fail('must not go on'), build: async () => assert.fail('must not go on'),
    say: () => {}, complain: (text: string) => { message = text; },
  });
  assert.equal(code, 1);
  assert.match(message, /could not open its data file.*Nothing was changed.*run npm run local again/);
  noStack(message);
  assert.match(details(t, message), /not a database/);
  assert.equal(readFileSync(join(dataDir, 'kaiju.db'), 'utf8'), damaged);
});

test('the password step tells leaving the prompt apart from a failure', async (t) => {
  const run = async (cli: string) => {
    const root = folder(t);
    put(root, 'server/cli.ts', cli);
    let message = '';
    const code = await runLocal({
      root, env: cleanEnv({ PORT: String(await freePort()) }), install: async () => {}, build: async () => {},
      say: () => {}, complain: (text: string) => { message = text; },
    });
    assert.equal(code, 1);
    noStack(message);
    return message;
  };
  // What Node prints when Ctrl+C is pressed at the prompt in a terminal.
  assert.match(await run(`console.error("AbortError: Aborted with Ctrl+C { code: 'ABORT_ERR' }"); process.exit(1);`), /No password was saved/);
  const failed = await run(`console.error('attempt to write a readonly database'); process.exit(1);`);
  assert.match(failed, /could not save your password.*may read and change it/);
  assert.match(details(t, failed), /readonly database/);
});

test('a busy port says so before anything is installed or built', async (t) => {
  const busy = await listen();
  t.after(() => busy.close());
  const { port } = busy.address() as AddressInfo;
  const run = start(t, { KAIJU_DATA: join(folder(t), 'data'), PORT: String(port) });
  assert.equal(await run.ended, 1);
  assert.match(run.output(), new RegExp(`Port ${port} is already in use.*Kaiju may already be running.*PORT`));
  assert.doesNotMatch(run.output(), /BUILD RAN|INSTALL RAN/);
  noStack(run.output());
});

test('a port taken just before the server starts gives the same plain message', async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url)), dataDir = join(folder(t), 'data'), port = await freePort();
  withPassword(dataDir);
  let busy: Server | undefined, message = '';
  t.after(() => busy?.close());
  const code = await runLocal({
    root, env: cleanEnv({ KAIJU_DATA: dataDir, PORT: String(port) }),
    install: async () => assert.fail('nothing to install'),
    build: async () => { busy = await listen(port); },
    say: () => {}, complain: (text: string) => { message = text; },
  });
  assert.equal(code, 1);
  assert.match(message, new RegExp(`Port ${port} is already in use`));
  noStack(message);
});

test('a failed download says what to do, and keeps npm\'s output in a file', async (t) => {
  const root = folder(t), npm = join(root, 'npm-cli.js'), said: string[] = [];
  lock(root);
  // Stands in for npm: records how it was called, then fails the way a lost connection does.
  writeFileSync(npm, `console.error('called with ' + process.argv.slice(2).join(' ')); console.error('    at hidden (stack)'); process.exit(1);`);
  const code = await runLocal({
    root, env: cleanEnv({ PORT: String(await freePort()), npm_execpath: npm }),
    build: async () => assert.fail('must not go on after a failed step'),
    say: () => {}, complain: (text: string) => said.push(text),
  });
  assert.equal(code, 1);
  assert.match(said.join('\n'), /could not download.*internet.*run npm run local again/);
  noStack(said.join('\n'));
  assert.match(details(t, said[0]), /called with ci --include=dev/);
});

test('the command itself explains a wrong PORT, and an old Node is told what to install', async (t) => {
  const run = start(t, { PORT: 'abc' }, [script]);
  assert.equal(await run.ended, 1);
  assert.match(run.output(), /PORT is set to "abc".*run npm run local again/);
  noStack(run.output());
  let message = '';
  assert.equal(await runLocal({ nodeVersion: '22.11.0', complain: (text: string) => { message = text; } }), 1);
  assert.match(message, /needs Node\.js 24 or newer.*22\.11\.0.*nodejs\.org/);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.local, 'node scripts/run-local.mjs');
});
