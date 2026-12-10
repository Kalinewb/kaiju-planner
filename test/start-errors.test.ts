// Starting server/index.ts when it cannot start: a plain sentence, one Details line, no stack trace.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listenProblem, UNEXPECTED } from '../server/start-errors.ts';
import { portFrom } from '../server/start-errors.ts';

const index = fileURLToPath(new URL('../server/index.ts', import.meta.url));

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-start-errors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs the server until it ends by itself, or stops it as soon as it listens. */
function start(env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith('KAIJU_') && name !== 'HOST' && name !== 'PORT');
  return new Promise((done) => {
    const child = spawn(process.execPath, [index], { env: { ...Object.fromEntries(own), HOST: '127.0.0.1', PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, killSignal: 'SIGKILL' });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; if (stdout.includes('listening on')) child.kill('SIGTERM'); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

function assertPlain(result: { code: number | null; stdout: string; stderr: string }, sentence: RegExp, detail: RegExp) {
  assert.ok(result.code !== 0 && result.code !== null, `exit code ${result.code}\n${result.stderr}`);
  assert.match(result.stderr, sentence);
  assert.match(result.stderr, detail);
  assert.equal(result.stderr.match(/^Details: /gm)?.length, 1, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /^\s*at |node:internal|listening on/m);
}

test('a port already in use says Kaiju may already be running', async (t) => {
  const other = createServer();
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  t.after(() => { other.close(); });
  const { port } = other.address() as AddressInfo;
  const result = await start({ KAIJU_DATA: join(folder(t), 'data'), PORT: String(port) });
  assertPlain(result, new RegExp(`port ${port} is already in use\\. Kaiju may already be running; close the other one or set PORT to another number\\.`), /^Details: listen EADDRINUSE/m);
});

test('a data folder that is a file says to check the folder', async (t) => {
  const data = join(folder(t), 'data');
  writeFileSync(data, 'a file, not a folder');
  assertPlain(await start({ KAIJU_DATA: data }), /could not use its data folder .*Check that the folder exists.*can be written to/, /^Details: .*(EEXIST|ENOTDIR)/m);
  assert.equal(readFileSync(data, 'utf8'), 'a file, not a folder');
});

test('a damaged database says not to delete it, and leaves it byte for byte', async (t) => {
  const data = join(folder(t), 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'kaiju.db'), 'garbage, not a database'.repeat(200));
  const before = readFileSync(join(data, 'kaiju.db'));
  assertPlain(await start({ KAIJU_DATA: data }), /could not open its data file .*Do not delete that file\..*put back your latest backup copy/, /^Details: .*not a database/m);
  assert.ok(readFileSync(join(data, 'kaiju.db')).equals(before));
});

test('a PORT that is not a number says what to set', async (t) => {
  assertPlain(await start({ KAIJU_DATA: join(folder(t), 'data'), PORT: 'abc' }), /PORT is not a port number\. Set PORT to a number/, /^Details: PORT is "abc"/m);
});

test('an unknown listening error keeps a plain sentence', () => {
  assert.equal(listenProblem('ESOMETHING', '127.0.0.1', 3210), UNEXPECTED);
});

test('a normal start still says it is listening', async (t) => {
  const result = await start({ KAIJU_DATA: join(folder(t), 'data') });
  assert.match(result.stdout, /^Kaiju Planner listening on http:\/\/127\.0\.0\.1:0$/m, result.stderr);
});

test('an empty PORT means not set, and so does a blank one', () => {
  for (const value of [undefined, '', '   ']) assert.equal(portFrom(value), 3210, JSON.stringify(value));
});

test('PORT takes a whole number from 0 to 65535 and refuses anything else', () => {
  assert.equal(portFrom('4000'), 4000);
  assert.equal(portFrom('0'), 0);
  for (const value of ['abc', '70000', '-1', '1.5']) assert.equal(portFrom(value), null, value);
});

test('an empty PORT starts the server on 3210, not on a random port', async (t) => {
  const result = await start({ KAIJU_DATA: join(folder(t), 'data'), PORT: '' });
  // 3210 may be taken on this computer, by a running Kaiju for one; then the refusal names it.
  if (result.stdout.includes('listening on')) assert.match(result.stdout, /^Kaiju Planner listening on http:\/\/127\.0\.0\.1:3210$/m);
  else assert.match(result.stderr, /port 3210 is already in use/);
});
