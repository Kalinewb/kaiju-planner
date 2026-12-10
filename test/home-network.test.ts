// Plain HTTP is only for the home network: which addresses count as home, and which proxies are believed
// when they say who really connected and whether it was over HTTPS.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, isPrivateIp } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const PUBLIC = '8.8.8.8';
const PROXY = '203.0.113.10'; // a public address, so nothing passes just because the proxy is on the home network
const REFUSED = 'Login is only allowed over HTTPS when you are not on your home network. Open the planner at its https:// address, or connect from your home network, then log in again.';
const forwarded = (client: string, proto: 'http' | 'https') => ({ 'x-forwarded-for': client, 'x-forwarded-proto': proto });
const loginRequest = (headers: Record<string, string>) => ({
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password: PW }),
});

const ADDRESSES: [string, boolean][] = [
  ['127.0.0.1', true], ['::1', true], ['10.0.0.1', true], ['172.16.0.1', true], ['172.31.255.255', true],
  ['192.168.0.1', true], ['::ffff:192.168.1.5', true], ['fc00::1', true], ['fd00::1', true], ['fe80::1', true],
  ['11.0.0.1', false], ['172.15.255.255', false], ['172.32.0.1', false], ['192.169.0.1', false], ['8.8.8.8', false],
  ['2001:db8::1', false], ['unknown', false], ['', false],
];

for (const [address, home] of ADDRESSES) {
  test(`"${address}" ${home ? 'is' : 'is not'} a home-network address`, () => {
    assert.equal(isPrivateIp(address), home);
  });
}

/** An app that believes only the named proxy, and a login sent over a connection from a chosen address. */
function behindProxy() {
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store: new Store(db), auth, trustedProxies: [PROXY] });
  return async (from: string, headers: Record<string, string>) => {
    // The third argument stands in for Node's connection, which getConnInfo reads the address from.
    const res = await app.request('/api/auth/login', loginRequest(headers), { incoming: { socket: { remoteAddress: from } } });
    return { status: res.status, json: await res.json() as any, cookie: res.headers.get('set-cookie') ?? '' };
  };
}

for (const from of [PROXY, `::ffff:${PROXY}`]) {
  test(`a named proxy connecting as ${from} is believed about the client and HTTPS`, async () => {
    const login = behindProxy();
    const secure = await login(from, forwarded(PUBLIC, 'https'));
    assert.equal(secure.status, 200);
    assert.match(secure.cookie, /^kaiju_session=/);
    assert.match(secure.cookie, /;\s*Secure/i);

    const plain = await login(from, forwarded(PUBLIC, 'http'));
    assert.equal(plain.status, 403);
    assert.equal(plain.json.error, REFUSED);
    assert.equal(plain.cookie, '');
  });
}

test('forwarded headers from any other address are ignored', async () => {
  const login = behindProxy();
  // A public caller cannot claim HTTPS or a home address for itself.
  for (const headers of [forwarded(PUBLIC, 'https'), forwarded('192.168.1.5', 'https'), forwarded('192.168.1.5', 'http')]) {
    const r = await login('198.51.100.9', headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.equal(r.json.error, REFUSED);
    assert.equal(r.cookie, '');
  }
  // From the home network the login works, but the claimed public client and HTTPS are not taken over.
  for (const proto of ['http', 'https'] as const) {
    const r = await login('192.168.1.20', forwarded(PUBLIC, proto));
    assert.equal(r.status, 200, proto);
    assert.match(r.cookie, /^kaiju_session=/);
    assert.doesNotMatch(r.cookie, /;\s*Secure/i);
  }
});

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Starts server/index.ts on this computer only, with its own temporary data; stopped and removed after the test. */
async function startServer(t: TestContext, settings: Record<string, string>): Promise<string> {
  const data = mkdtempSync(join(tmpdir(), 'kaiju-home-'));
  let stop = async () => {};
  t.after(async () => { await stop(); rmSync(data, { recursive: true, force: true }); });
  const db = openDb(join(data, 'kaiju.db'));
  new Auth(db).setPassword(PW);
  db.close();

  const port = await freePort();
  // Settings of the computer running the tests must not leak into this server.
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith('KAIJU_'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.ts', import.meta.url))], {
    env: { ...Object.fromEntries(own), HOST: '127.0.0.1', PORT: String(port), KAIJU_DATA: data, ...settings },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000, killSignal: 'SIGKILL', // a last resort if the test run itself hangs
  });
  const closed = new Promise<void>((done) => child.once('close', () => done()));
  stop = async () => { child.kill('SIGKILL'); await closed; };

  let output = '';
  await new Promise<void>((ready, failed) => {
    const timer = setTimeout(() => failed(new Error(`the server did not start in 20 seconds:\n${output}`)), 20_000);
    const read = (chunk: Buffer) => {
      output += chunk;
      if (output.includes('listening on')) { clearTimeout(timer); ready(); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('error', (e) => { clearTimeout(timer); failed(e); });
    child.once('close', () => { clearTimeout(timer); failed(new Error(`the server stopped before it was ready:\n${output}`)); });
  });
  return `http://127.0.0.1:${port}`;
}

test('the started server reads KAIJU_TRUSTED_PROXIES and KAIJU_SESSION_DAYS', { timeout: 60_000 }, async (t) => {
  // Spaces and the IPv4-mapped form are on purpose: the connection below arrives from 127.0.0.1.
  const url = await startServer(t, { KAIJU_TRUSTED_PROXIES: ' ::ffff:127.0.0.1 , 10.0.0.2 ', KAIJU_SESSION_DAYS: '2' });
  const login = (headers: Record<string, string>) =>
    fetch(`${url}/api/auth/login`, { ...loginRequest(headers), signal: AbortSignal.timeout(10_000) });

  const secure = await login(forwarded(PUBLIC, 'https'));
  assert.equal(secure.status, 200);
  const cookie = secure.headers.get('set-cookie') ?? '';
  assert.match(cookie, /^kaiju_session=/);
  assert.match(cookie, /;\s*Secure/i);
  assert.match(cookie, /;\s*Max-Age=172800(;|$)/i);

  const plain = await login(forwarded(PUBLIC, 'http'));
  assert.equal(plain.status, 403);
  assert.deepEqual(await plain.json(), { error: REFUSED });
  assert.equal(plain.headers.get('set-cookie'), null);
});
