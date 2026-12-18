// The connector sends its version, and Settings says plainly when a connector that connected lately is out of date.
// An older connector (no version) keeps working with every tool; a request without the header is never refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { CONNECTOR_HEADER, CONNECTOR_RECENT_DAYS, CONNECTOR_REVISION, connectCommand, updateCommand } from '../shared/connect.ts';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const SOURCE = readFileSync('mcp/server.ts', 'utf8');
// The real connector remembers a token's power level in the home folder: give it one of its own.
const HOME = mkdtempSync(join(tmpdir(), 'kaiju-connector-version-home-'));
process.on('exit', () => rmSync(HOME, { recursive: true, force: true }));

function setup() {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  let cookie = '';
  const req = async (method: string, path: string, hdr: Record<string, string> = {}, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && hdr.cookie === undefined) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const ready = req('POST', '/api/auth/login', {}, { password: 'correct horse battery' });
  const owner = async (method: string, path: string, body?: unknown) => { await ready; return req(method, path, { cookie }, body); };
  const token = async (scope: string, name = scope) => (await owner('POST', '/api/tokens', { name, scope })).json as { id: string; token: string };
  /** A request the way an older connector makes it: Node's own fetch, no version. */
  const OLD = { 'user-agent': 'node' };
  const as = (t: { token: string }, extra: Record<string, string> = {}) => (method: string, path: string) => req(method, path, { authorization: `Bearer ${t.token}`, ...extra });
  const old = () => owner('GET', '/api/tokens/connector');
  const lastUsed = (id: string, iso: string) => db.prepare('UPDATE api_tokens SET last_used=? WHERE id=?').run(iso, id);
  const noted = () => (db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'connector:%'").get() as { n: number }).n;
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { app, db, req, owner, token, as, old, OLD, lastUsed, noted, count };
}

const LIST = '/api/entities?kind=project';

test('the connector file sends its version with every request, and the number matches the planner', () => {
  assert.match(SOURCE, new RegExp(`const CONNECTOR_REVISION = ${CONNECTOR_REVISION};`));
  assert.match(SOURCE, new RegExp(`const CONNECTOR_HEADER = '${CONNECTOR_HEADER}';`));
  const fetches = SOURCE.match(/await fetch\(BASE \+ [^\n]*/g) ?? [];
  assert.equal(fetches.length, 2, 'the connector makes its requests in two places: the API call and the upload');
  for (const f of fetches) assert.match(f, /\[CONNECTOR_HEADER\]: String\(CONNECTOR_REVISION\)/);
});

test('never connected: no notice with no tokens, a token never used, or tokens used by something that is not a connector', async () => {
  const s = setup();
  assert.deepEqual((await s.old()).json, { expected: CONNECTOR_REVISION, old: [] });
  await s.token('drafts', 'unused');
  assert.deepEqual((await s.old()).json.old, []);
  const script = await s.token('drafts', 'script');
  assert.equal((await s.as(script, { 'user-agent': 'curl/8.0' })('GET', LIST)).status, 200);
  assert.deepEqual((await s.old()).json.old, [], 'a script or a build loop with no version is not a connector');
});

test('an old connector (no version) connected lately: the notice names it', async () => {
  const s = setup();
  const t = await s.token('drafts', 'Laptop');
  assert.equal((await s.as(t, s.OLD)('GET', LIST)).status, 200, 'an old connector keeps working');
  const r = (await s.old()).json;
  assert.equal(r.old.length, 1);
  assert.equal(r.old[0].name, 'Laptop'); assert.equal(r.old[0].version, null); assert.ok(r.old[0].last_used);
});

test('an older number counts as old; the current number and a newer one do not', async () => {
  const s = setup();
  const t = await s.token('drafts');
  const call = (v: string) => s.as(t, { [CONNECTOR_HEADER]: v })('GET', LIST);
  await call(String(CONNECTOR_REVISION - 1));
  assert.deepEqual((await s.old()).json.old.map((o: { version: number }) => o.version), [CONNECTOR_REVISION - 1]);
  await call(String(CONNECTOR_REVISION));
  assert.deepEqual((await s.old()).json.old, [], 'a connector that sends the current version is not old');
  await call(String(CONNECTOR_REVISION + 5));
  assert.deepEqual((await s.old()).json.old, [], 'a newer connector than the planner is not old either');
});

test('once a token has sent a version, a request without one does not make it old again', async () => {
  const s = setup();
  const t = await s.token('drafts');
  await s.as(t, { [CONNECTOR_HEADER]: String(CONNECTOR_REVISION) })('GET', LIST);
  await s.as(t, s.OLD)('GET', LIST);
  assert.deepEqual((await s.old()).json.old, []);
});

test('saving the connector again clears the notice', async () => {
  const s = setup();
  const t = await s.token('drafts');
  await s.as(t, s.OLD)('GET', LIST);
  assert.equal((await s.old()).json.old.length, 1);
  await s.as(t, { ...s.OLD, [CONNECTOR_HEADER]: String(CONNECTOR_REVISION) })('GET', LIST);
  assert.deepEqual((await s.old()).json.old, []);
});

test('only a connector used in the last days counts, and a revoked token takes its note with it', async () => {
  const s = setup();
  const t = await s.token('drafts');
  await s.as(t, s.OLD)('GET', LIST);
  s.lastUsed(t.id, new Date(Date.now() - (CONNECTOR_RECENT_DAYS + 1) * 86_400_000).toISOString());
  assert.deepEqual((await s.old()).json.old, [], 'last used long ago');
  s.lastUsed(t.id, new Date().toISOString());
  assert.equal((await s.old()).json.old.length, 1);
  await s.owner('DELETE', `/api/tokens/${t.id}`);
  assert.deepEqual((await s.old()).json.old, []);
  assert.equal(s.noted(), 0);
});

test('by hand: a new token on a current connector does not clear the old token, revoking it does', async () => {
  const s = setup();
  const laptop = await s.token('drafts', 'Laptop');
  await s.as(laptop, s.OLD)('GET', LIST); // the old by-hand connection, running the cloned copy
  const fresh = await s.token('drafts', 'Laptop again');
  await s.as(fresh, { ...s.OLD, [CONNECTOR_HEADER]: String(CONNECTOR_REVISION) })('GET', LIST); // its full connect command, pasted
  assert.deepEqual((await s.old()).json.old.map((o: { name: string }) => o.name), ['Laptop'], 'the old token is still named, so the notice must say to revoke it');
  assert.equal((await s.owner('DELETE', `/api/tokens/${laptop.id}`)).status, 200);
  assert.deepEqual((await s.old()).json.old, [], 'revoking the old token, as the notice says, clears the notice');
  assert.equal((await s.as(fresh, { [CONNECTOR_HEADER]: String(CONNECTOR_REVISION) })('GET', LIST)).status, 200, 'the new connection keeps working');
});

test('a request without the header, or with a junk one, is answered exactly as before and leaves no history', async () => {
  const s = setup();
  const t = await s.token('drafts');
  const plain = await s.as(t)('GET', LIST);
  assert.equal(plain.status, 200);
  for (const junk of ['', 'abc', '1.5', '-1', '9'.repeat(40), 'x'.repeat(5000)]) {
    const r = await s.as(t, { [CONNECTOR_HEADER]: junk })('GET', LIST);
    assert.equal(r.status, 200, `header "${junk.slice(0, 10)}" must not change the answer`);
    assert.deepEqual(r.json, plain.json);
  }
  assert.equal(s.noted(), 0, 'junk is ignored');
  const before = s.count('history');
  await s.as(t, s.OLD)('GET', LIST);
  await s.as(t, s.OLD)('POST', '/api/links');
  assert.equal(s.noted(), 1);
  assert.equal(s.count('history'), before, 'noting a version is not a change to the plan');
});

test('a wrong token is still refused and never recorded', async () => {
  const s = setup();
  const r = await s.as({ token: 'kpt_' + 'z'.repeat(40) }, { ...s.OLD, [CONNECTOR_HEADER]: '0' })('GET', LIST);
  assert.equal(r.status, 401);
  assert.equal(s.noted(), 0);
});

test('who may read the notice data: the owner and a full token only, one test per power level', async () => {
  const s = setup();
  assert.equal((await s.old()).status, 200);
  for (const [scope, want] of [['drafts', 403], ['manager', 403], ['admin', 403], ['full', 200]] as const) {
    const t = await s.token(scope);
    assert.equal((await s.as(t)('GET', '/api/tokens/connector')).status, want, scope);
  }
  assert.equal((await s.req('GET', '/api/tokens/connector')).status, 401, 'not logged in');
});

test('the real connector sends the current version on its first contact', async () => {
  const s = setup();
  const t = await s.token('drafts', 'Real');
  const server = serve({ fetch: s.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, HOME, USERPROFILE: HOME, KAIJU_URL: url, KAIJU_TOKEN: t.token, KAIJU_CHECK: '1' } });
    let out = ''; child.stdout.on('data', (d) => (out += d));
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    await new Promise((r) => child.once('close', r));
    assert.match(out, /"serverInfo"/);
    const row = s.db.prepare('SELECT value FROM settings WHERE key=?').get(`connector:${t.id}`) as { value: string } | undefined;
    assert.equal(row?.value, String(CONNECTOR_REVISION));
    assert.deepEqual((await s.old()).json.old, []);
  } finally { server.close(); }
});

test('the update command saves only the connector file: no token, no change to Claude Code', () => {
  for (const shell of ['posix', 'powershell'] as const) {
    const u = updateCommand(shell, 'https://planner.example');
    assert.ok(u.includes('https://planner.example/mcp/server.ts'));
    assert.ok(u.includes('.kaiju-planner'));
    assert.doesNotMatch(u, /kpt_|KAIJU_TOKEN|mcp add|mcp remove/);
    assert.match(u, /open it again/);
    assert.ok(connectCommand(shell, 'https://planner.example', 'kpt_' + 'a'.repeat(30)).includes('mcp add'), 'the full command is unchanged');
  }
});

const visit = () => Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

test('Settings shows nothing when no old connector has connected', async (t) => {
  visit();
  const { createElement } = await import('react');
  const { ConnectorNotice } = await import('../web/src/connector-notice.tsx');
  const none = await draw(t, createElement(ConnectorNotice), () => ({ expected: CONNECTOR_REVISION, old: [] }));
  assert.equal(none.textContent, '');
});

test('Settings tells an old connector in plain words with the command to paste', async (t) => {
  visit();
  const { createElement } = await import('react');
  const { ConnectorNotice } = await import('../web/src/connector-notice.tsx');
  const shown = await draw(t, createElement(ConnectorNotice), () => ({ expected: CONNECTOR_REVISION, old: [{ id: 'abc123', name: 'Laptop', last_used: '2026-12-10T09:00:00.000Z', version: null }] }));
  const text = shown.textContent;
  assert.match(text, /“Laptop”/);
  assert.match(text, /out of date/);
  assert.match(text, /You do not need a new token/);
  assert.ok(text.includes('https://planner.example/mcp/server.ts'), 'the command is on screen');
  assert.doesNotMatch(text.split('Copy command')[0], /abc123|undefined|null|revision/i, 'no internal ids or raw values');
});

test('Settings tells a connection set up by hand what to do when the notice stays after a restart', async (t) => {
  visit();
  const { createElement } = await import('react');
  const { ConnectorNotice } = await import('../web/src/connector-notice.tsx');
  const shown = await draw(t, createElement(ConnectorNotice), () => ({ expected: CONNECTOR_REVISION, old: [{ id: 'abc123', name: 'Laptop', last_used: '2026-12-10T09:00:00.000Z', version: null }] }));
  const text = shown.textContent;
  assert.match(text, /Still showing after you opened Claude Code again\?/);
  assert.match(text, /set up by hand/);
  assert.match(text, /new token/);
  assert.match(text, /full connect command/);
  assert.ok(text.includes('claude mcp remove kaiju-planner --scope local'), 'the command that removes the old by-hand connection is on screen');
  assert.match(text, /mcp\/server\.ts/, 'updating the downloaded copy is the other way out');
  // A new token gets a note of its own, so the old one stays listed until it is revoked: the notice must say so.
  assert.match(text, /press Revoke next to “Laptop” in the list below/);
  assert.match(text, /that token stops working, and this notice goes away/);
  assert.doesNotMatch(text, /goes away as soon as a current connector connects/, 'not true on the by-hand path');
  // The normal path is unchanged: the pasted command still ends "Done" and still points at the saved file.
  assert.ok(text.includes('Done. Close Claude Code and open it again so it uses the new connector.'));
});

test('the README and the update command say what a by-hand connection needs', () => {
  const readme = readFileSync('README.md', 'utf8');
  assert.ok(readme.includes('claude mcp remove kaiju-planner --scope local'));
  assert.match(readme, /set up by hand/);
  assert.match(readme, /press \*\*Revoke\*\* next to the old token/);
  assert.match(readme, /goes away as soon as a current connector connects with that token, or when you revoke it/);
  assert.doesNotMatch(readFileSync('shared/connect.ts', 'utf8'), /the saved file is the one\s+the connection already points to/);
});
