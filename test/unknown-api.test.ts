import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const webDir = mkdtempSync(join(tmpdir(), 'kaiju-unknown-api-'));
after(() => rmSync(webDir, { recursive: true, force: true }));
const INDEX = '<!doctype html><title>app</title>';
writeFileSync(join(webDir, 'index.html'), INDEX);

const PASSWORD = 'correct horse battery';
const db = openDb(':memory:');
const auth = new Auth(db);
auth.setPassword(PASSWORD);
const tokens = new ApiTokens(db);
const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), webDir });

const request = (method: string, path: string, headers: Record<string, string>) =>
  app.request(path, {
    method,
    headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...headers },
    body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
  });

const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = login.headers.get('set-cookie')!.split(';')[0];
const bearer = (scope: string) => ({ authorization: `Bearer ${tokens.create(`${scope} bot`, scope).token}` });

const NOT_AN_ADDRESS = 'This address is not part of the planner. If Claude Code or another program sent it, update that program or check the address it uses.';
const UNKNOWN = ['/api/nothing-here', '/api/projects/1/nothing-here', '/api/'];

async function assertNotFound(method: string, path: string, headers: Record<string, string>, who: string) {
  const what = `${who}: ${method} ${path}`;
  const r = await request(method, path, headers);
  assert.equal(r.status, 404, what);
  assert.match(r.headers.get('content-type') ?? '', /application\/json/, what);
  const text = await r.text();
  assert.ok(!text.includes(INDEX), `${what} must not return the app page`);
  assert.deepEqual(JSON.parse(text), { error: NOT_AN_ADDRESS }, what);
}

test('unknown /api/: a signed-in browser gets "Not found" for reads and writes', async () => {
  for (const path of UNKNOWN)
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) await assertNotFound(method, path, { cookie }, 'signed in');
});

test('unknown /api/: an access token gets "Not found" for every request its level lets through', async () => {
  // drafts and manager tokens are refused unknown writes before the router, so only their reads reach it.
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const headers = bearer(scope);
    for (const path of UNKNOWN) await assertNotFound('GET', path, headers, `${scope} token`);
  }
  for (const scope of ['admin', 'full']) {
    const headers = bearer(scope);
    for (const path of UNKNOWN)
      for (const method of ['POST', 'PATCH', 'DELETE']) await assertNotFound(method, path, headers, `${scope} token`);
  }
});

test('unknown /api/: an in-app address still returns the page, so the web app is on', async () => {
  const r = await request('GET', '/settings', { cookie });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(await r.text(), INDEX);
});
