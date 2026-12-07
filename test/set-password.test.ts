// "set-password": nothing typed in a terminal is shown, and the other ways of giving a password work as before.
// No failure message here may contain a password, so results are checked with assert.ok and a fixed message.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.ts';
import { Auth, MIN_PASSWORD } from '../server/auth.ts';

const cli = fileURLToPath(new URL('../server/cli.ts', import.meta.url));
const OLD = 'the earlier password';
const NEW = 'correct horse battery';
const SHORT = 'tiny-secret';
const SAVED = 'Password saved. All existing logins were signed out.';
const TOO_SHORT = `Password must be at least ${MIN_PASSWORD} characters.`;
const NOT_SAVED = 'No password was saved. To choose one, run this command again.';
const PIPED_PROMPT = `New password (at least ${MIN_PASSWORD} characters): `;
const HIDDEN_PROMPT = `New password (at least ${MIN_PASSWORD} characters; nothing shows while you type): `;

/** A temporary data folder whose database already has the password OLD. */
function data(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-password-'));
  const db = openDb(join(dir, 'kaiju.db'));
  const auth = new Auth(db);
  auth.setPassword(OLD);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const stored = () => (db.prepare("SELECT value FROM settings WHERE key='password'").get() as { value: string }).value;
  return { dir, auth, stored };
}

function environment(set: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.KAIJU_NEW_PASSWORD;
  return { ...env, ...set };
}

const secretFree = (output: string, ...secrets: string[]) =>
  assert.ok(secrets.every((secret) => !output.includes(secret)), 'a password was printed');

function run(dir: string, set: Record<string, string> = {}, input = '') {
  return spawnSync(process.execPath, [cli, 'set-password'], {
    env: environment({ KAIJU_DATA: dir, ...set }), input, encoding: 'utf8', timeout: 20_000,
  });
}

// --- KAIJU_NEW_PASSWORD ---

test('KAIJU_NEW_PASSWORD: a valid password is saved, without asking and without printing it', (t) => {
  const { dir, auth } = data(t);
  const set = run(dir, { KAIJU_NEW_PASSWORD: NEW });
  secretFree(set.stdout + set.stderr, NEW);
  assert.equal(set.status, 0);
  assert.ok(set.stdout === `${SAVED}\n`, 'only the saved message is shown');
  assert.ok(auth.check(NEW), 'the new password is accepted');
  assert.ok(!auth.check(OLD), 'the earlier password is refused');
});

test('KAIJU_NEW_PASSWORD: a short password is refused in plain words and nothing changes', (t) => {
  const { dir, auth, stored } = data(t);
  const before = stored();
  const set = run(dir, { KAIJU_NEW_PASSWORD: SHORT });
  secretFree(set.stdout + set.stderr, SHORT);
  assert.notEqual(set.status, 0);
  assert.ok(set.stderr.includes(TOO_SHORT), 'the length message is shown');
  assert.ok(stored() === before, 'the stored password is unchanged');
  assert.ok(auth.check(OLD), 'the earlier password still works');
});

test('changing the password signs out a session made before it', (t) => {
  const { dir, auth } = data(t);
  const { token } = auth.createSession();
  assert.equal(auth.validSession(token), true);
  assert.equal(run(dir, { KAIJU_NEW_PASSWORD: NEW }).status, 0);
  assert.equal(auth.validSession(token), false);
});

// --- Piped input ---

test('piped input: the password is read and saved, with the same output as before', (t) => {
  const { dir, auth } = data(t);
  const set = run(dir, {}, `${NEW}\n`);
  secretFree(set.stdout + set.stderr, NEW);
  assert.equal(set.status, 0);
  assert.ok(set.stdout === `${PIPED_PROMPT}${SAVED}\n`, 'the prompt and the saved message are unchanged');
  assert.ok(auth.check(NEW), 'the new password is accepted');
});

test('piped input: a short password is refused and nothing changes', (t) => {
  const { dir, stored } = data(t);
  const before = stored();
  const set = run(dir, {}, `${SHORT}\n`);
  secretFree(set.stdout + set.stderr, SHORT);
  assert.equal(set.status, 1);
  assert.ok(set.stderr.includes(TOO_SHORT), 'the length message is shown');
  assert.ok(stored() === before, 'the stored password is unchanged');
});

test('piped input that ends without an answer saves nothing (exit 13, which npm run local relies on)', (t) => {
  const { dir, stored } = data(t);
  const before = stored();
  assert.equal(run(dir).status, 13);
  assert.ok(stored() === before, 'the stored password is unchanged');
});

// --- A terminal, imitated on every platform ---
// The child is told its input is a terminal, and reports each time it switches the terminal's own echo off or on.

const PRETEND = `data:text/javascript,${encodeURIComponent(`
  process.stdin.isTTY = true;
  process.stdin.setRawMode = (raw) => { process.stderr.write(raw ? '[echo off]' : '[echo on]'); return process.stdin; };
`)}`;

/** Starts a program and waits for `prompt` before typing, as a person would. */
async function typing(t: TestContext, file: string, args: string[], env: NodeJS.ProcessEnv, prompt: string, keys: string) {
  const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', typed = false;
  const ended = new Promise<number | null>((done) => child.on('close', done));
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  t.after(async () => { clearTimeout(timer); child.kill('SIGKILL'); await ended; });
  child.stdout.on('data', (d) => {
    stdout += d;
    if (typed || !stdout.includes(prompt)) return;
    typed = true;
    child.stdin.write(keys);
  });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await ended;
  assert.ok(typed, 'the password prompt appeared');
  return { code, stdout, stderr };
}

const atTerminal = (t: TestContext, dir: string, keys: string) =>
  typing(t, process.execPath, ['--import', PRETEND, cli, 'set-password'], environment({ KAIJU_DATA: dir }), HIDDEN_PROMPT, keys);

/** The echo was switched off, and the last switch turned it back on. */
function echoRestored(stderr: string) {
  const switches = stderr.match(/\[echo (on|off)\]/g) ?? [];
  assert.equal(switches[0], '[echo off]');
  assert.equal(switches.at(-1), '[echo on]');
}

test('terminal: typed characters are not shown, Backspace works, and the echo comes back', async (t) => {
  const { dir, auth } = data(t);
  // "X" is typed by mistake and removed with Backspace.
  const set = await atTerminal(t, dir, `${NEW}X\x7f\r`);
  secretFree(set.stdout + set.stderr, NEW, 'correct');
  assert.equal(set.code, 0);
  assert.ok(set.stdout === `${HIDDEN_PROMPT}\n${SAVED}\n`, 'only the prompt and the saved message are shown');
  echoRestored(set.stderr);
  assert.ok(auth.check(NEW), 'the new password is accepted');
});

test('terminal: a short password is refused in plain words and the echo comes back', async (t) => {
  const { dir, stored } = data(t);
  const before = stored();
  const set = await atTerminal(t, dir, `${SHORT}\r`);
  secretFree(set.stdout + set.stderr, SHORT);
  assert.equal(set.code, 1);
  assert.ok(set.stderr.includes(TOO_SHORT), 'the length message is shown');
  echoRestored(set.stderr);
  assert.ok(stored() === before, 'the stored password is unchanged');
});

for (const [name, key] of [['Ctrl+C', '\x03'], ['Ctrl+D', '\x04']]) {
  test(`terminal: ${name} saves nothing, says what to do and gives the echo back`, async (t) => {
    const { dir, stored } = data(t);
    const before = stored();
    // Ctrl+D only leaves an empty line; Ctrl+C also leaves one with something typed.
    const set = await atTerminal(t, dir, key === '\x03' ? `${NEW}${key}` : key);
    secretFree(set.stdout + set.stderr, NEW);
    assert.equal(set.code, 130);
    assert.ok(set.stderr.includes(NOT_SAVED), 'says what happened and what to do');
    assert.doesNotMatch(set.stderr, /^\s+at |node:internal|Error/m);
    echoRestored(set.stderr);
    assert.ok(stored() === before, 'the stored password is unchanged');
  });
}

test('npm run local calls a left password prompt (exit 130) unsaved, not a failure', async (t) => {
  const path: string = '../scripts/run-local.mjs';
  const { runLocal } = await import(path);
  const root = mkdtempSync(join(tmpdir(), 'kaiju-password-local-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'server'));
  writeFileSync(join(root, 'server', 'cli.ts'), `console.error(${JSON.stringify(NOT_SAVED)}); process.exit(130);`);
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  const env = environment({ PORT: String(port) });
  delete env.HOST;
  delete env.KAIJU_DATA;
  let message = '';
  const code = await runLocal({ root, env, install: async () => {}, build: async () => {}, say: () => {}, complain: (text: string) => { message = text; } });
  assert.equal(code, 1);
  assert.match(message, /No password was saved.*Run npm run local again/);
});

// --- A real terminal ---
// "script" (Linux, util-linux) runs the command in one and passes on everything the terminal shows.

const realTerminal = process.platform === 'linux'
  && spawnSync('script', ['-qec', 'test -t 0', '/dev/null'], { input: '', env: { ...process.env, SHELL: '/bin/sh' }, timeout: 10_000 }).status === 0;

/** Runs set-password in a real terminal, then asks the terminal for its settings. */
const inTerminal = (t: TestContext, dir: string, keys: string, pipe = '') =>
  typing(t, 'script', ['-qec', `"$NODE" "$CLI" set-password ${pipe}; echo "exit=$?"; stty -a`, '/dev/null'],
    environment({ KAIJU_DATA: dir, SHELL: '/bin/sh', NODE: process.execPath, CLI: cli }), HIDDEN_PROMPT, keys);

for (const [name, keys, exit] of [['Enter', `${NEW}\r`, 0], ['Ctrl+C', `${NEW}\x03`, 130]] as const) {
  test(`real terminal: nothing typed appears, and the echo is on again after ${name}`, { skip: !realTerminal && 'needs Linux "script"' }, async (t) => {
    const { dir, auth } = data(t);
    const set = await inTerminal(t, dir, keys);
    secretFree(set.stdout + set.stderr, NEW, 'correct');
    assert.ok(set.stdout.includes(`exit=${exit}`), `ends with ${exit}`);
    const settings = set.stdout.split(`exit=${exit}`)[1].split(/\s+/);
    assert.ok(settings.includes('echo') && settings.includes('icanon'), 'the terminal is back to normal');
    assert.equal(auth.check(NEW), exit === 0);
  });
}

test('real terminal: nothing typed appears when the output is not the terminal', { skip: !realTerminal && 'needs Linux "script"' }, async (t) => {
  const { dir, auth } = data(t);
  const set = await inTerminal(t, dir, `${NEW}\r`, '| cat');
  secretFree(set.stdout + set.stderr, NEW, 'correct');
  assert.ok(auth.check(NEW), 'the new password is accepted');
});

// --- The commands list and the start-up warning ---

const NO_PASSWORD_WARNING = 'No password is set yet';

/** This computer's environment without any KAIJU_* setting, so none leaks into the program under test. */
function cleanEnvironment(set: Record<string, string>): NodeJS.ProcessEnv {
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith('KAIJU_'));
  return { ...Object.fromEntries(own), ...set };
}

/** A temporary data folder that nothing has used yet. */
function freshFolder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-password-fresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function command(dir: string, args: string[], set: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    env: cleanEnvironment({ KAIJU_DATA: dir, ...set }), input: '', encoding: 'utf8', timeout: 20_000,
  });
}

for (const [name, args] of [['no argument', []], ['an unknown argument', ['reset-everything']]] as const) {
  test(`${name} lists the commands and saves no password`, (t) => {
    const dir = freshFolder(t);
    // A password is offered, so a command that wrongly saved it would be caught.
    const listed = command(dir, [...args], { KAIJU_NEW_PASSWORD: NEW });
    assert.equal(listed.status, 0);
    assert.equal(listed.stdout, 'Commands: set-password\n');
    const db = openDb(join(dir, 'kaiju.db'));
    t.after(() => db.close());
    assert.equal(new Auth(db).hasPassword(), false);
  });
}

// Ends the server once it has said it is listening. Anything it prints in the same step, as the warning is,
// comes out first, so the output is complete and a missing warning really is missing.
const QUIT_WHEN_LISTENING = `data:text/javascript,${encodeURIComponent(`
  const log = console.log;
  console.log = (...args) => {
    log(...args);
    if (String(args[0]).includes('listening on')) setImmediate(() => process.exit(0));
  };
`)}`;

/** Starts server/index.ts on this computer only and returns everything it printed while starting. */
function startUp(dir: string): string {
  const server = fileURLToPath(new URL('../server/index.ts', import.meta.url));
  const started = spawnSync(process.execPath, ['--import', QUIT_WHEN_LISTENING, server], {
    env: cleanEnvironment({ KAIJU_DATA: dir, HOST: '127.0.0.1', PORT: '0', KAIJU_COMMIT: 'test' }),
    encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL',
  });
  const output = started.stdout + started.stderr;
  assert.equal(started.status, 0, `the server did not start:\n${output}`);
  assert.match(output, /listening on/);
  return output;
}

test('the started server warns that a password is missing only until one is set', (t) => {
  const dir = freshFolder(t);
  assert.ok(startUp(dir).includes(NO_PASSWORD_WARNING), 'a fresh data folder gets the warning');
  assert.equal(command(dir, ['set-password'], { KAIJU_NEW_PASSWORD: NEW }).status, 0);
  assert.ok(!startUp(dir).includes(NO_PASSWORD_WARNING), 'no warning once a password exists');
});
