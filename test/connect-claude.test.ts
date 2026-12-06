// Connecting Claude Code with one pasted command: the served file, the command itself, and the "it worked" signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { CONNECTOR_PATH, NODE_NEEDED, connectCommand, guessShell, sendsUnencrypted } from '../shared/connect.ts';
import { assertBefore } from './text-order.ts';

const SOURCE = readFileSync('mcp/server.ts', 'utf8');
const TOKEN = 'kpt_' + 'Ab1-_'.repeat(9);
// The check start remembers the token's power level in the home folder: give these connectors one of their own.
process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'kaiju-connect-test-home-'));
process.on('exit', () => rmSync(process.env.HOME!, { recursive: true, force: true }));

function make(extra: Record<string, unknown> = {}) {
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const app = createApp({ store: new Store(db), auth, limiter: new LoginLimiter(), ...extra });
  return { app, tokens, lastUsed: () => (tokens.list() as { last_used: string | null }[])[0].last_used };
}
async function listen(app: ReturnType<typeof make>['app']) {
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
/** Starts the MCP server, sends "initialize", closes its input and waits for it to end. */
async function initialize(file: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', file], { env: { ...process.env, KAIJU_CHECK: '', ...env } });
  let out = ''; child.stdout.on('data', (d) => (out += d));
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  await new Promise((r) => child.once('close', r));
  return JSON.parse(out.trim());
}

test('the planner serves its own mcp/server.ts, without a login, as plain text', async () => {
  const r = await make().app.request(CONNECTOR_PATH);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), SOURCE);
  assert.match(r.headers.get('content-type') ?? '', /^text\/plain/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('the served file stands alone (only node: imports) and holds no secrets', () => {
  const imports = [...SOURCE.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const i of imports) assert.match(i, /^node:/);
  assert.doesNotMatch(SOURCE, /kpt_[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}/);
});

test('no other file can be fetched through it', async () => {
  const webDir = mkdtempSync(join(tmpdir(), 'kaiju-connect-web-'));
  try {
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>app</title>');
    for (const app of [make().app, make({ webDir }).app]) {
      const { server, url } = await listen(app);
      try {
        for (const p of [
          '/mcp', '/mcp/', '/mcp/other.ts', '/mcp/server.ts/', '/mcp/server.ts/../../server/auth.ts', '/mcp/..%2fserver%2fauth.ts',
          '/mcp/%2e%2e/package.json', '/mcp/server.ts%2f..%2f..%2fpackage.json', '/server/auth.ts', '/package.json', '/data/kaiju.db',
          '/..%2f..%2fpackage.json', `${CONNECTOR_PATH}.bak`,
        ]) {
          const body = await (await fetch(url + p)).text();
          assert.ok(body === '<!doctype html><title>app</title>' || /not found/i.test(body), `${p} answered: ${body.slice(0, 80)}`);
        }
        // a query cannot choose another file
        assert.equal(await (await fetch(`${url}${CONNECTOR_PATH}?file=../package.json&path=/etc/passwd`)).text(), SOURCE);
        assert.notEqual((await fetch(url + CONNECTOR_PATH, { method: 'POST' })).headers.get('content-type'), 'text/plain; charset=utf-8');
      } finally { server.close(); }
    }
  } finally { rmSync(webDir, { recursive: true, force: true }); }
});

test('the command has no placeholder, and the token is only given to "claude mcp add"', () => {
  const origin = 'https://planner.example.com';
  for (const shell of ['posix', 'powershell'] as const) {
    const cmd = connectCommand(shell, origin, TOKEN);
    assert.doesNotMatch(cmd, /\/path\/to|<[^>]*>|\.\.\.|YOUR_|\n/);
    assert.ok(cmd.includes(`'${origin}${CONNECTOR_PATH}'`), 'downloads from this planner');
    assert.equal(cmd.split(TOKEN).length, 2, 'the token appears exactly once');
    assert.ok(cmd.includes(`claude mcp add --scope user kaiju-planner --env 'KAIJU_URL=${origin}' --env 'KAIJU_TOKEN=${TOKEN}'`));
    for (const url of cmd.match(/https?:\/\/[^\s'"]+/g)!) assert.ok(!url.includes(TOKEN));
    assert.ok(cmd.includes(`Node.js ${NODE_NEEDED} or newer`));
    assertBefore(cmd, 'claude mcp add', 'KAIJU_CHECK', 'checks after registering');
  }
  const ps = connectCommand('powershell', origin, TOKEN);
  assert.ok(!ps.includes('&&'), 'Windows PowerShell 5.1 has no &&');
  assert.ok(ps.includes("'--' node"));
});

test('the right command is guessed per system, and plain http away from this computer is noticed', () => {
  assert.equal(guessShell('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'powershell');
  assert.equal(guessShell('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'posix');
  assert.equal(guessShell('Mozilla/5.0 (X11; Linux x86_64)'), 'posix');
  for (const h of ['localhost', '127.0.0.1', '[::1]', 'kaiju.localhost']) assert.equal(sendsUnencrypted('http:', h), false, h);
  for (const h of ['192.168.1.20', 'planner.example.com', 'localhost.example.com', '127.example.com']) assert.equal(sendsUnencrypted('http:', h), true, h);
  assert.equal(sendsUnencrypted('https:', 'planner.example.com'), false);
});

test('connector: only the check start contacts the planner, which sets the token\'s last-used time', async () => {
  const { app, tokens, lastUsed } = make();
  const { token } = tokens.create('laptop');
  const { server, url } = await listen(app);
  try {
    const env = { KAIJU_URL: url, KAIJU_TOKEN: token };
    assert.equal((await initialize('mcp/server.ts', env)).result.serverInfo.name, 'kaiju-planner');
    assert.equal(lastUsed(), null, 'an ordinary start sends nothing');
    assert.equal((await initialize('mcp/server.ts', { ...env, KAIJU_CHECK: '1' })).result.serverInfo.name, 'kaiju-planner');
    assert.ok(lastUsed());
  } finally { server.close(); }
});

test('connector: the check start still answers when the planner cannot be reached', async () => {
  const r = await initialize('mcp/server.ts', { KAIJU_URL: 'http://127.0.0.1:1', KAIJU_TOKEN: TOKEN, KAIJU_CHECK: '1' });
  assert.equal(r.result.serverInfo.name, 'kaiju-planner');
});

// Runs the macOS/Linux command as pasted, with a stand-in "claude" that records what it is told and,
// for "mcp get", starts the registered server the way Claude Code does.
const canRun = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v curl']).status === 0;
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs'); const { spawnSync } = require('node:child_process');
const log = process.env.HOME + '/claude-calls.json';
const calls = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
const args = process.argv.slice(2); calls.push(args); fs.writeFileSync(log, JSON.stringify(calls));
if (args[1] === 'get') fs.writeFileSync(process.env.HOME + '/claude-get-folder', process.cwd());
if (args[1] === 'remove') process.exit(1); // nothing registered yet
if (args[1] === 'get') {
  const add = calls.find((c) => c[1] === 'add');
  const env = { ...process.env };
  add.forEach((a, i) => { if (a === '--env') { const eq = add[i + 1].indexOf('='); env[add[i + 1].slice(0, eq)] = add[i + 1].slice(eq + 1); } });
  const [cmd, ...rest] = add.slice(add.indexOf('--') + 1);
  const r = spawnSync(cmd, rest, { env, input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\\n', encoding: 'utf8' });
  process.stdout.write(r.stdout); process.exit(r.status);
}
`;
async function paste(cmd: string, home: string) {
  const child = spawn('sh', ['-c', cmd], { cwd: home, env: { ...process.env, HOME: home, KAIJU_CHECK: '', PATH: join(home, 'bin') + delimiter + process.env.PATH } });
  let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  const code = await new Promise<number | null>((r) => child.once('close', r));
  return { code, out };
}
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'kaiju connect home ')); // spaces on purpose
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'claude'), FAKE_CLAUDE); chmodSync(join(home, 'bin', 'claude'), 0o755);
  return home;
}

test('the pasted command downloads the file, registers it and reaches the planner', { skip: !canRun }, async () => {
  const { app, tokens, lastUsed } = make();
  const { token } = tokens.create('laptop');
  const { server, url } = await listen(app);
  const home = fakeHome();
  try {
    const r = await paste(connectCommand('posix', url, token), home);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Done\. Go back to your planner/);
    assert.ok(!r.out.includes(token), 'the command never prints the token');
    const saved = join(home, '.kaiju-planner', 'server.mts');
    assert.equal(readFileSync(saved, 'utf8'), SOURCE);
    const calls = JSON.parse(readFileSync(join(home, 'claude-calls.json'), 'utf8'));
    assert.deepEqual(calls, [
      ['mcp', 'remove', '--scope', 'user', 'kaiju-planner'],
      ['mcp', 'add', '--scope', 'user', 'kaiju-planner', '--env', `KAIJU_URL=${url}`, '--env', `KAIJU_TOKEN=${token}`, '--', 'node', saved],
      ['mcp', 'get', 'kaiju-planner'],
    ]);
    assert.ok(lastUsed(), 'the planner saw the token, so Settings can say Connected');
    // checked from the connector's folder, so a connection made by hand in the current folder cannot take its place
    assert.equal(readFileSync(join(home, 'claude-get-folder'), 'utf8'), realpathSync(join(home, '.kaiju-planner')));
  } finally { server.close(); rmSync(home, { recursive: true, force: true }); }
});

test('the pasted command stops with plain words on an old Node.js, and changes nothing', { skip: !canRun }, async () => {
  const home = fakeHome();
  try {
    writeFileSync(join(home, 'bin', 'node'), '#!/bin/sh\nexit 1\n'); chmodSync(join(home, 'bin', 'node'), 0o755);
    const r = await paste(connectCommand('posix', 'http://127.0.0.1:1', TOKEN), home);
    assert.notEqual(r.code, 0);
    assert.match(r.out, new RegExp(`needs Node\\.js ${NODE_NEEDED} or newer`));
    assert.ok(!existsSync(join(home, 'claude-calls.json')));
    assert.ok(!existsSync(join(home, '.kaiju-planner')));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the pasted command leaves Claude Code alone when the download fails', { skip: !canRun }, async () => {
  const home = fakeHome();
  try {
    const r = await paste(connectCommand('posix', 'http://127.0.0.1:1', TOKEN), home);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /Could not download from your planner.*paste this command again/);
    assert.ok(!existsSync(join(home, 'claude-calls.json')));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// PowerShell goes on to the next statement after a failed cmdlet, so the line has to stop itself.
test('the Windows command stops at a failed download, before it touches Claude Code', () => {
  const ps = connectCommand('powershell', 'https://planner.example.com', TOKEN);
  const guard = ps.match(/try \{[^{}]*Invoke-WebRequest [^{}]*-ErrorAction Stop[^{}]*\} catch \{[^{}]*throw 'Could not download from your planner\.[^']*' \}/);
  assert.ok(guard, 'the download is inside try, and catch throws');
  assert.ok(guard.index! + guard[0].length < ps.indexOf('claude mcp '), 'nothing reaches Claude Code before the download worked');
  assertBefore(ps, '$global:LASTEXITCODE = 1', 'claude mcp add', 'an add that never started is not read as success');
  assert.match(ps, /if \(\$LASTEXITCODE -ne 0\) \{ throw 'Claude Code could not save the connection\.[^']*' \}/, 'a failed add stops the line');
});

const pwsh = ['pwsh', 'powershell'].find((c) => spawnSync(c, ['-NoProfile', '-Command', 'exit 0']).status === 0);
test('run in PowerShell, a failed download leaves Claude Code alone', { skip: !pwsh }, () => {
  const home = mkdtempSync(join(tmpdir(), 'kaiju connect ps '));
  try {
    // "claude" and "node" are stand-in functions; USERPROFILE and HOME keep any file inside the temporary folder.
    const script = `Set-Variable HOME '${home}' -Force; function claude { Write-Output 'CLAUDE-WAS-CALLED' }; function node { '${NODE_NEEDED}' }; ` +
      connectCommand('powershell', 'http://127.0.0.1:1', TOKEN);
    const r = spawnSync(pwsh!, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
    const out = r.stdout + r.stderr;
    assert.match(out, /Could not download from your planner/);
    assert.doesNotMatch(out, /CLAUDE-WAS-CALLED|Done\. Go back/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
