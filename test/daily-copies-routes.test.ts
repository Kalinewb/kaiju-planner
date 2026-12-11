// GET /api/daily-copies, and the run that switching the setting on starts. The copies hold logins, so only the owner's
// signed-in session may ask about them.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { dailyCopies } from '../server/daily-copies.ts';

const REFUSAL = 'Only you, signed in to the app, can see or use safety copies.';

async function setup(t: TestContext, { available = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-daily-'));
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const copies = dailyCopies({ db, dataDir });
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), ...(available ? { dailyCopies: copies } : {}) });
  const req = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: await res.json() as any };
  };
  const { cookie } = await req('POST', '/api/auth/login', { password: 'correct horse battery' });
  const owner = (method: string, path: string, body?: unknown) => req(method, path, body, { cookie });
  /** The run that switching on starts is not awaited by the reply; two turns of the loop see it done. */
  const settle = async () => { for (let i = 0; i < 2; i++) await new Promise<void>((done) => setImmediate(done)); };
  return { req, owner, copies, settle };
}

test('daily copies route: needs a login', async (t) => {
  const { req } = await setup(t);
  assert.equal((await req('GET', '/api/daily-copies')).status, 401);
});

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  test(`daily copies route: a ${scope} token is refused`, async (t) => {
    const { req, owner } = await setup(t);
    const { token } = (await owner('POST', '/api/tokens', { name: scope, scope })).json;
    const r = await req('GET', '/api/daily-copies', undefined, { authorization: `Bearer ${token}` });
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { error: REFUSAL });
  });
}

test('daily copies route: off, then switching on makes the first copy straight away', async (t) => {
  const { owner, settle } = await setup(t);
  assert.deepEqual((await owner('GET', '/api/daily-copies')).json, { on: false, available: true, copies: [], last_error: null });
  assert.equal((await owner('POST', '/api/experimental', { daily_copies: true })).json.daily_copies, true);
  await settle();
  const r = (await owner('GET', '/api/daily-copies')).json;
  assert.equal(r.on, true);
  assert.equal(r.copies.length, 1);
  assert.deepEqual(Object.keys(r.copies[0]).sort(), ['bytes', 'day', 'made', 'name']);
});

test('daily copies route: switching off keeps the copies already made', async (t) => {
  const { owner, settle, copies } = await setup(t);
  await owner('POST', '/api/experimental', { daily_copies: true });
  await settle();
  await owner('POST', '/api/experimental', { daily_copies: false });
  const r = (await owner('GET', '/api/daily-copies')).json;
  assert.equal(r.on, false);
  assert.equal(copies.list().length, 1);
});

test('daily copies route: a planner started without them says so, and the switch still saves', async (t) => {
  const { owner } = await setup(t, { available: false });
  assert.equal((await owner('POST', '/api/experimental', { daily_copies: true })).status, 200);
  assert.deepEqual((await owner('GET', '/api/daily-copies')).json, { on: true, available: false, copies: [], last_error: null });
});
