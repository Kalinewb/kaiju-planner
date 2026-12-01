// Changing the order of items really changes it, all of it or none of it, and only the owner (or an admin or
// full token) may do it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const GONE = 'Some of these items no longer exist. Reload the page and try again.';

/** A project with three features, in the order they were added. */
async function setup() {
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    return { status: r.status, cookie: r.headers.get('set-cookie'), json: await r.json() as any };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const asToken = async (scope: string) => {
    const { token } = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  };
  const add = async (kind: string, name: string, project_id?: string) => (await owner('POST', '/api/entities', { kind, project_id, data: { name } })).json.id as string;
  const pid = await add('project', 'P');
  const ids = [await add('feature', 'One', pid), await add('feature', 'Two', pid), await add('feature', 'Three', pid)];
  const order = async () => ((await owner('GET', `/api/entities?project=${pid}&kind=feature`)).json as { id: string }[]).map((e) => e.id);
  return { owner, asToken, order, ids };
}

test('posting the ids in a new order changes the order the features come back in', async () => {
  const { owner, order, ids: [a, b, c] } = await setup();
  assert.deepEqual(await order(), [a, b, c]);
  const r = await owner('POST', '/api/reorder', { ids: [c, b, a] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.deepEqual(await order(), [c, b, a]);
});

test('a list with an item that does not exist changes nothing and says what to do', async () => {
  const { owner, order, ids: [a, b, c] } = await setup();
  await owner('POST', '/api/reorder', { ids: [c, b, a] });
  // the unknown id comes after two that would move, so applying part of the list would show
  const r = await owner('POST', '/api/reorder', { ids: [a, b, 'no-such-item', c] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, GONE);
  assert.deepEqual(await order(), [c, b, a]);
  // the refused change is fully closed: the next one works
  assert.equal((await owner('POST', '/api/reorder', { ids: [b, a, c] })).status, 200);
  assert.deepEqual(await order(), [b, a, c]);
});

test('an item that was deleted meanwhile counts as one that does not exist', async () => {
  const { owner, order, ids: [a, b, c] } = await setup();
  assert.equal((await owner('DELETE', `/api/entities/${b}`)).status, 200);
  const r = await owner('POST', '/api/reorder', { ids: [c, b, a] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, GONE);
  assert.deepEqual(await order(), [a, c]);
});

test('an admin token may change the order; a manager token may not', async () => {
  const { asToken, order, ids: [a, b, c] } = await setup();
  const refused = await (await asToken('manager'))('POST', '/api/reorder', { ids: [c, b, a] });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.needs_scope, 'admin');
  assert.deepEqual(await order(), [a, b, c]);
  const allowed = await (await asToken('admin'))('POST', '/api/reorder', { ids: [c, b, a] });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await order(), [c, b, a]);
});
