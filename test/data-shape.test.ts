import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const MESSAGE = 'The fields must be sent in "data" as an object, for example {"name": "Export"}, not as text, a number or a list. Nothing was saved. Send them again as an object.';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const raw = (m: string, p: string, body: unknown, h: Record<string, string>) => app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  const login = await raw('POST', '/api/auth/login', { password: 'correct horse battery' }, {});
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const principals: Record<string, Record<string, string>> = { owner: { cookie } };
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const r = await raw('POST', '/api/tokens', { name: scope, scope }, { cookie });
    principals[scope] = { authorization: `Bearer ${(await r.json() as { token: string }).token}` };
  }
  const pid = (await (await raw('POST', '/api/entities', { kind: 'project', data: { name: 'P' } }, { cookie })).json() as { id: string }).id;
  const eid = (await (await raw('POST', '/api/entities', { kind: 'part', project_id: pid, data: { name: 'Notch' } }, { cookie })).json() as { id: string }).id;
  return { raw, principals, pid, eid, store };
}

for (const who of ['owner', 'drafts', 'manager', 'admin', 'full']) {
  test(`${who}: data that is not an object is refused and nothing changes`, async () => {
    const { raw, principals, pid, eid, store } = await setup();
    const h = principals[who];
    const count = () => store.list({}).length;
    const before = JSON.stringify(store.get(eid));
    const n = count();
    for (const data of ['{"name":"Export"}', ['a'], 7, true]) {
      const post = await raw('POST', '/api/entities', { kind: 'part', project_id: pid, data }, h);
      assert.equal(post.status, 400, `POST ${JSON.stringify(data)}`);
      assert.equal((await post.json() as { error: string }).error, MESSAGE);
      const patch = await raw('PATCH', `/api/entities/${eid}`, { data }, h);
      assert.equal(patch.status, 400, `PATCH ${JSON.stringify(data)}`);
      assert.equal((await patch.json() as { error: string }).error, MESSAGE);
    }
    assert.equal(count(), n);
    assert.equal(JSON.stringify(store.get(eid)), before); // data, prov and updated_at untouched
  });

  test(`${who}: an object, a missing data and a null data still work`, async () => {
    const { raw, principals, pid } = await setup();
    const h = principals[who];
    const made = await raw('POST', '/api/entities', { kind: 'part', project_id: pid, data: { name: 'Export' } }, h);
    assert.equal(made.status, 201);
    const eid = (await made.json() as { id: string }).id; // its own record: tokens may not overwrite the owner's text
    assert.equal((await raw('POST', '/api/entities', { kind: 'part', project_id: pid }, h)).status, 201);
    assert.equal((await raw('POST', '/api/entities', { kind: 'part', project_id: pid, data: null }, h)).status, 201);
    assert.equal((await raw('PATCH', `/api/entities/${eid}`, { data: { name: 'Renamed' } }, h)).status, 200);
    assert.equal((await raw('PATCH', `/api/entities/${eid}`, { data: null }, h)).status, 200);
  });
}
