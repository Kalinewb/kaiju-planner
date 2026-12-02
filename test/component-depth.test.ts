// Components nest at most 12 levels deep, counting everything inside the one that is placed. A tree that is already
// deeper (a restore from Trash may bring one back) can still be edited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PLAIN = 'Moving it there would nest components more than 12 levels deep. Choose a place higher up in the structure.';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const raw = (m: string, p: string, body?: unknown, h: Record<string, string> = {}) => app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = await raw('POST', '/api/auth/login', { password: 'correct horse battery' });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const pid = ((await (await raw('POST', '/api/entities', { kind: 'project', data: { name: 'P' } }, cookie)).json()) as { id: string }).id;
  const add = async (name: string, parent_id = '') => {
    const r = await raw('POST', '/api/entities', { kind: 'part', project_id: pid, data: { name, parent_id } }, cookie);
    return { status: r.status, body: await r.json() as { id: string; error?: string } };
  };
  const move = async (id: string, parent_id: string) => {
    const r = await raw('PATCH', `/api/entities/${id}`, { data: { parent_id } }, cookie);
    return { status: r.status, body: await r.json() as { error?: string } };
  };
  const rename = async (id: string, name: string) => {
    const r = await raw('PATCH', `/api/entities/${id}`, { data: { name } }, cookie);
    return { status: r.status, body: await r.json() as { data?: { name: string }; error?: string } };
  };
  /** A chain of components, each inside the one before; the first is at the top level. */
  const chain = async (n: number, parent_id = '') => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) { const r = await add(`Level ${i + 1}`, ids[i - 1] ?? parent_id); assert.equal(r.status, 201); ids.push(r.body.id); }
    return ids;
  };
  const parents = () => Object.fromEntries(store.list({ project_id: pid, kind: 'part' }).map((p) => [p.id, p.data.parent_id ?? '']));
  return { db, store, pid, add, move, rename, chain, parents };
}

test('moving a component that has 3 levels beneath it under a parent at depth 10 is refused and changes nothing', async () => {
  const { add, move, chain, parents } = await setup();
  const deep = await chain(10); // the last one is at level 10
  const mover = (await add('Mover')).body.id;
  const child = (await add('Child', mover)).body.id;
  const grand = (await add('Grandchild', child)).body.id;
  const great = (await add('Great-grandchild', grand)).body.id;
  const before = parents();
  const r = await move(mover, deep[9]);
  assert.equal(r.status, 400);
  assert.equal(r.body.error, PLAIN);
  assert.deepEqual(parents(), before);
  assert.equal(before[great], grand);
});

test('the same move under a parent at depth 8 succeeds', async () => {
  const { add, move, chain, parents } = await setup();
  const deep = await chain(8);
  const mover = (await add('Mover')).body.id;
  const child = (await add('Child', mover)).body.id;
  const grand = (await add('Grandchild', child)).body.id;
  const great = (await add('Great-grandchild', grand)).body.id;
  const r = await move(mover, deep[7]); // the mover lands at 9 and its contents at 10, 11 and 12
  assert.equal(r.status, 200);
  const p = parents();
  assert.equal(p[mover], deep[7]); assert.equal(p[child], mover); assert.equal(p[great], grand);
});

test('a single component can be placed at depth 12 and not 13', async () => {
  const { add, move, chain, parents } = await setup();
  const eleven = await chain(11);
  const ok = await add('Twelfth', eleven[10]);
  assert.equal(ok.status, 201);
  const refused = await add('Thirteenth', ok.body.id);
  assert.equal(refused.status, 400);
  assert.match(refused.body.error!, /more than 12 levels deep\. Choose a place higher up in the structure\./);
  // moving an existing loose component there is held to the same limit
  const loose = (await add('Loose')).body.id;
  const before = parents();
  const m = await move(loose, ok.body.id);
  assert.equal(m.status, 400); assert.equal(m.body.error, PLAIN);
  assert.deepEqual(parents(), before);
  assert.equal((await move(loose, eleven[10])).status, 200);
});

test('a tree that is already deeper than 12 levels can still be edited, but not moved deeper', async () => {
  const { db, store, add, move, rename, chain, parents } = await setup();
  const ids = await chain(12);
  // Write the extra levels straight into the database, as a restore from Trash can leave them
  let last = ids[11];
  for (let i = 13; i <= 15; i++) {
    const id = (await add(`Level ${i}`)).body.id;
    const row = db.prepare('SELECT data FROM entities WHERE id = ?').get(id) as { data: string };
    db.prepare('UPDATE entities SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.data), parent_id: last }), id);
    last = id;
  }
  assert.equal(store.get(last).data.parent_id !== '', true);
  const r = await rename(last, 'Renamed deep one');
  assert.equal(r.status, 200); assert.equal(r.body.data?.name, 'Renamed deep one');
  assert.equal((await rename(ids[0], 'Renamed top')).status, 200);
  assert.equal((await rename(ids[5], 'Renamed middle')).status, 200);
  // saving the same place again is not a move
  assert.equal((await move(last, parents()[last])).status, 200);
  // but putting something new under the deep end is refused
  const loose = (await add('Loose')).body.id;
  assert.equal((await move(loose, last)).status, 400);
});
