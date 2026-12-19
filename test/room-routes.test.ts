// GET /api/room and GET /api/old-copies: the owner's signed-in session only, every token refused by the handler, and
// nothing read from the disk while "Room on your planner" is off.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { roomReader } from '../server/room.ts';
import type { RoomReader } from '../server/room.ts';

const MB = 1024 * 1024;
const REFUSAL = 'Only you, signed in to the app, can see how much room your planner has.';

async function setup(t: TestContext, { reader = true, free = 2048 * MB }: { reader?: boolean; free?: number } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-room-routes-'));
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  mkdirSync(join(dataDir, 'pre-update-copies'));
  writeFileSync(join(dataDir, 'pre-update-copies', 'kaiju-20261215-184210-abc1234.db'), Buffer.alloc(1000));
  // A reader that counts what it is asked, around the real one.
  const real = roomReader({ dataDir, statfs: () => ({ bavail: free, bsize: 1 }) });
  const reads = { room: 0, oldCopies: 0 };
  const counted: RoomReader = { room: () => { reads.room++; return real.room(); }, oldCopies: () => { reads.oldCopies++; return real.oldCopies(); } };
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), ...(reader ? { room: counted } : {}) });
  const req = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (method: string, path: string, body?: unknown) => req(method, path, body, { cookie });
  return { req, owner, reads, dataDir };
}

test('room routes: need a login', async (t) => {
  const { req } = await setup(t);
  assert.equal((await req('GET', '/api/room')).status, 401);
  assert.equal((await req('GET', '/api/old-copies')).status, 401);
});

test('room routes: the switch is off to begin with, and the owner is told so without anything being read', async (t) => {
  const { owner, reads } = await setup(t);
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: false, free: null, low: false });
  const r = await owner('GET', '/api/old-copies');
  assert.equal(r.status, 409);
  assert.match(r.json.error, /switched off/);
  assert.match(r.json.error, /Settings/);
  assert.deepEqual(reads, { room: 0, oldCopies: 0 });
});

test('room routes: with the switch on, the owner gets the room and the copies', async (t) => {
  const { owner, reads } = await setup(t, { free: 2048 * MB });
  assert.equal((await owner('POST', '/api/experimental', { planner_room: true })).json.planner_room, true);
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: true, free: 2048 * MB, low: false });
  const r = await owner('GET', '/api/old-copies');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { free: 2048 * MB, low: false, copies: 1, bytes: 1000, kept_for_help: 0, unchecked: [] });
  assert.deepEqual(reads, { room: 1, oldCopies: 1 });
});

test('room routes: low room is said by both routes', async (t) => {
  const { owner } = await setup(t, { free: 100 * MB });
  await owner('POST', '/api/experimental', { planner_room: true });
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: true, free: 100 * MB, low: true });
  assert.equal((await owner('GET', '/api/old-copies')).json.low, true);
});

test('room routes: switching it off again stops the reading, and changes nothing on disk', async (t) => {
  const { owner, reads, dataDir } = await setup(t);
  await owner('POST', '/api/experimental', { planner_room: true });
  await owner('GET', '/api/old-copies');
  await owner('POST', '/api/experimental', { planner_room: false });
  const before = { ...reads };
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: false, free: null, low: false });
  assert.equal((await owner('GET', '/api/old-copies')).status, 409);
  assert.deepEqual(reads, before);
  assert.deepEqual(readdirSync(join(dataDir, 'pre-update-copies')), ['kaiju-20261215-184210-abc1234.db']);
});

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  for (const on of [false, true]) {
    test(`room routes: a ${scope} token is refused by both routes, with the switch ${on ? 'on' : 'off'}, and nothing is read`, async (t) => {
      const { req, owner, reads } = await setup(t);
      if (on) await owner('POST', '/api/experimental', { planner_room: true });
      const { token } = (await owner('POST', '/api/tokens', { name: scope, scope })).json;
      for (const path of ['/api/room', '/api/old-copies']) {
        const r = await req('GET', path, undefined, { authorization: `Bearer ${token}` });
        assert.equal(r.status, 403, `${path}: ${JSON.stringify(r.json)}`);
        assert.deepEqual(r.json, { error: REFUSAL });
      }
      assert.deepEqual(reads, { room: 0, oldCopies: 0 });
    });
  }
}

test('room routes: a planner started without a reader answers plainly and does not crash', async (t) => {
  const { owner } = await setup(t, { reader: false });
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: false, free: null, low: false });
  assert.equal((await owner('GET', '/api/old-copies')).status, 409);
  await owner('POST', '/api/experimental', { planner_room: true });
  assert.deepEqual((await owner('GET', '/api/room')).json, { on: true, free: null, low: false });
  const r = await owner('GET', '/api/old-copies');
  assert.equal(r.status, 503);
  assert.match(r.json.error, /Ask whoever set up your planner/);
});

test('room routes: a reader that fails gives the usual plain error, not a stack', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-room-fail-'));
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  t.mock.method(console, 'error', () => {});
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const broken: RoomReader = { room: () => { throw new Error('disk exploded at /secret/path'); }, oldCopies: async () => { throw new Error('disk exploded at /secret/path'); } };
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), room: broken });
  const h = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const cookie = (await app.request('/api/auth/login', { method: 'POST', headers: h, body: JSON.stringify({ password: 'correct horse battery' }) })).headers.get('set-cookie')!.split(';')[0];
  await app.request('/api/experimental', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ planner_room: true }) });
  for (const path of ['/api/room', '/api/old-copies']) {
    const res = await app.request(path, { headers: { ...h, cookie } });
    assert.equal(res.status, 500);
    assert.doesNotMatch(JSON.stringify(await res.json()), /secret|exploded/);
  }
});
