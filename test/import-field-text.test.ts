import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  let n = 0;
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), safetyCopy: () => `copy-${++n}` });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  return { call, login: () => call('POST', '/api/auth/login', { password: 'correct horse battery' }) };
}

/** A small export file with one project and one 'Not decided' decision whose fields are the given values. */
function fileWith(data: Record<string, unknown>, approved?: Record<string, unknown>) {
  const at = '2026-01-01T00:00:00.000Z';
  return {
    format: 'kaiju-planner-export', version: 1,
    entities: [
      { id: 'p1', kind: 'project', status: 'Active', title: 'P', data: { name: 'P' }, created_at: at, updated_at: at },
      { id: 'd1', kind: 'decision', project_id: 'p1', status: 'Not decided', title: 'D', data: { name: 'D', ...data }, approved: approved ?? null, created_at: at, updated_at: at },
    ],
  };
}

const projectCount = async (call: any) => (await call('GET', '/api/entities?kind=project')).json.length;

test('a number in a field becomes text, and Needs you, the list and the record still open', async () => {
  const { call, login } = setup();
  await login();
  assert.equal((await call('POST', '/api/import', fileWith({ chosen: 5 }))).status, 200);
  const newest = (await call('GET', '/api/entities?kind=project')).json[0];
  const pid = newest.id;
  const decisions = await call('GET', `/api/entities?project=${pid}&kind=decision`);
  assert.equal(decisions.status, 200);
  assert.equal(decisions.json[0].data.chosen, '5');
  assert.equal((await call('GET', `/api/projects/${pid}/attention`)).status, 200);
  const one = await call('GET', `/api/entities/${decisions.json[0].id}`);
  assert.equal(one.status, 200);
  assert.equal(one.json.entity.data.chosen, '5');
});

test('a yes/no in a field becomes true or false, an empty value is left out, approved values too', async () => {
  const { call, login } = setup();
  await login();
  assert.equal((await call('POST', '/api/import', fileWith({ chosen: true, reason: false, question: null, options: 'A' }, { name: 'D', chosen: 7 }))).status, 200);
  const pid = (await call('GET', '/api/entities?kind=project')).json[0].id;
  const d = (await call('GET', `/api/entities?project=${pid}&kind=decision`)).json[0];
  assert.equal(d.data.chosen, 'true');
  assert.equal(d.data.reason, 'false');
  assert.equal(d.data.options, 'A');
  assert.equal('question' in d.data, false);
  assert.equal(d.approved.chosen, '7');
  assert.equal((await call('GET', `/api/projects/${pid}/attention`)).status, 200);
});

test('a field holding an object or a list refuses the file and adds nothing', async () => {
  const { call, login } = setup();
  await login();
  for (const bad of [{ chosen: { a: 1 } }, { chosen: ['a', 'b'] }]) {
    const r = await call('POST', '/api/import', fileWith(bad));
    assert.equal(r.status, 400);
    assert.match(r.json.error, /damaged, so nothing was imported/);
  }
  const r = await call('POST', '/api/import', fileWith({ chosen: 'ok' }, { name: 'D', chosen: { a: 1 } }));
  assert.equal(r.status, 400);
  assert.equal(await projectCount(call), 0);
});

test('a normal export still imports as before', async () => {
  const { call, login } = setup();
  await login();
  const pid = (await call('POST', '/api/entities', { kind: 'project', data: { name: 'Home' } })).json.id;
  await call('POST', '/api/entities', { kind: 'decision', project_id: pid, data: { name: 'D', chosen: 'Blue' } });
  const file = (await call('GET', `/api/export?project=${pid}`)).json;
  assert.equal((await call('POST', '/api/import', file)).status, 200);
  const copy = (await call('GET', '/api/entities?kind=project')).json.find((p: any) => p.id !== pid);
  const d = (await call('GET', `/api/entities?project=${copy.id}&kind=decision`)).json[0];
  assert.equal(d.data.chosen, 'Blue');
  assert.equal((await call('GET', `/api/projects/${copy.id}/attention`)).status, 200);
});
