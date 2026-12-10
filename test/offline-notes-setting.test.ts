import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function setup() {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const req = async (path: string, body: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: await res.json() as any };
  };
  const { cookie } = await req('/api/auth/login', { password: 'correct horse battery' });
  const owner = (body?: unknown) => req('/api/experimental', body, { cookie });
  const token = async (scope: string) => {
    const { json } = await req('/api/tokens', { name: scope, scope }, { cookie });
    return (body?: unknown) => req('/api/experimental', body, { authorization: `Bearer ${json.token}` });
  };
  return { db, owner, token };
}

test('write ideas without a connection: off by default, and the owner changes only that switch', async () => {
  const { db, owner } = await setup();
  const before = (await owner()).json;
  assert.equal(before.offline_notes, false);
  assert.deepEqual((await owner({ offline_notes: true })).json, { ...before, offline_notes: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_offline_notes'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner({ offline_notes: false })).json, before);
});

for (const scope of ['drafts', 'manager']) {
  test(`write ideas without a connection: a ${scope} token cannot change it`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))({ offline_notes: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.equal((await owner()).json.offline_notes, false);
  });
}

for (const scope of ['admin', 'full']) {
  test(`write ideas without a connection: ${scope} token may change it`, async () => {
    const { owner, token } = await setup();
    assert.equal((await (await token(scope))({ offline_notes: true })).status, 200);
    assert.equal((await owner()).json.offline_notes, true);
  });
}

test('write ideas without a connection: the Shell copies each loaded setting to the device', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /syncDeviceSwitch\(experimental\.data \? experimental\.data\.offline_notes === true : null\)/);
});
