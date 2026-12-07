import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const APP_POLICY = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const filesDir = join(tempDir('kaiju-files-'), 'files');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir });
  const raw = async (m: string, p: string, body?: BodyInit, h: Record<string, string> = {}) => app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', ...h }, body });
  const login = await raw('POST', '/api/auth/login', JSON.stringify({ password: 'correct horse battery' }), { 'content-type': 'application/json' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const { id } = await (await raw('POST', '/api/files', PNG, { cookie })).json() as { id: string };
  return { raw, cookie, id, filesDir };
}

function assertSafetyHeaders(r: Response) {
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
}

function assertUsualHeaders(r: Response) {
  assert.equal(r.headers.get('content-security-policy'), APP_POLICY);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assertSafetyHeaders(r);
}

function assertPictureHeaders(r: Response) {
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(r.headers.get('cache-control'), 'private, max-age=3600');
  assertSafetyHeaders(r);
}

test('an uploaded picture is sandboxed and cached only by the browser that asked', async () => {
  const { raw, cookie, id } = await setup();
  const got = await raw('GET', `/api/files/${id}`, undefined, { cookie });
  assertPictureHeaders(got);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), PNG);
  assertPictureHeaders(await raw('HEAD', `/api/files/${id}`, undefined, { cookie }));
});

test('a picture read with an access token has the same headers', async () => {
  const { raw, cookie, id } = await setup();
  const made = await raw('POST', '/api/tokens', JSON.stringify({ name: 't' }), { cookie, 'content-type': 'application/json' });
  const { token } = await made.json() as { token: string };
  assertPictureHeaders(await raw('GET', `/api/files/${id}`, undefined, { authorization: `Bearer ${token}` }));
});

test('a missing picture and a picture asked for without a login are never stored', async () => {
  const { raw, cookie, id, filesDir } = await setup();
  const unknown = await raw('GET', '/api/files/00000000-0000-0000-0000-000000000000', undefined, { cookie });
  assert.equal(unknown.status, 404);
  assertUsualHeaders(unknown);
  const loggedOut = await raw('GET', `/api/files/${id}`);
  assert.equal(loggedOut.status, 401);
  assertUsualHeaders(loggedOut);
  rmSync(join(filesDir, id));
  const gone = await raw('GET', `/api/files/${id}`, undefined, { cookie });
  assert.equal(gone.status, 404);
  assertUsualHeaders(gone);
});

test('an ordinary API reply is never stored and keeps the app policy', async () => {
  const { raw, cookie } = await setup();
  const r = await raw('GET', '/api/overview', undefined, { cookie });
  assert.equal(r.status, 200);
  assertUsualHeaders(r);
});
