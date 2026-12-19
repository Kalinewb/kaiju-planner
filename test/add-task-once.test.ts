// A token that retries must not add the same task twice under one feature. The owner, other features, features
// with no task of that name, and finished or deleted tasks are not held back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const owner: Record<string, string> = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const token = (scope: 'drafts' | 'manager' | 'admin' | 'full'): Record<string, string> => ({ authorization: `Bearer ${new ApiTokens(db).create(scope, scope).token}` });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name, description: 'x' } });
  const add = async (who: Record<string, string>, data: Record<string, string>) => {
    const res = await app.request('/api/entities', { method: 'POST', headers: { ...from, ...who }, body: JSON.stringify({ kind: 'task', project_id: project.id, data }) });
    return { status: res.status, json: await res.json() as any };
  };
  const tasks = () => store.list({ project_id: project.id, kind: 'task' });
  return { store, project, feature, add, tasks, owner, token };
}

test('same task is not added twice under one feature, for every token level', async () => {
  for (const scope of ['drafts', 'manager', 'admin', 'full'] as const) {
    const { feature, add, tasks, token } = await planner();
    const f = feature('Watering');
    const who = token(scope);
    const first = await add(who, { name: 'Add timer', feature_id: f.id });
    assert.equal(first.status, 201, scope);
    const again = await add(who, { name: '  ADD TIMER ', feature_id: f.id, description: 'retry' });
    assert.equal(again.status, 409, scope);
    assert.ok(again.json.error.includes(first.json.id), 'the answer gives the existing id');
    assert.match(again.json.error, /already exists/);
    assert.match(again.json.error, /nothing was saved/);
    assert.match(again.json.error, /kaiju_update_item/);
    assert.equal(again.json.id, first.json.id);
    assert.equal(tasks().length, 1, scope);
  }
});

test('same task is not added twice: other features, no feature and the owner are unchanged', async () => {
  const { feature, add, tasks, token, owner } = await planner();
  const a = feature('Watering'); const b = feature('Pruning');
  const who = token('manager');
  assert.equal((await add(who, { name: 'Add timer', feature_id: a.id })).status, 201);
  assert.equal((await add(who, { name: 'Add timer', feature_id: b.id })).status, 201, 'another feature');
  assert.equal((await add(who, { name: 'Loose' })).status, 201);
  assert.equal((await add(who, { name: 'Loose' })).status, 201, 'no feature is added as before');
  assert.equal((await add(owner, { name: 'Add timer', feature_id: a.id })).status, 201, 'the owner may add it again');
  assert.equal(tasks().length, 5);
});

test('same task is not added twice: finished, rejected and deleted tasks do not count', async () => {
  const { store, feature, add, tasks, token } = await planner();
  const f = feature('Watering');
  const who = token('manager');
  const done = (await add(who, { name: 'Done one', feature_id: f.id })).json;
  store.setStatus(done.id, 'Completed', true);
  assert.equal((await add(who, { name: 'Done one', feature_id: f.id })).status, 201);
  const gone = (await add(who, { name: 'Gone one', feature_id: f.id })).json;
  store.remove(gone.id, false, 'You', 'test');
  assert.equal((await add(who, { name: 'Gone one', feature_id: f.id })).status, 201);
  // a task still being worked on does count
  const busy = (await add(who, { name: 'Busy', feature_id: f.id })).json;
  store.setStatus(busy.id, 'In progress');
  assert.equal((await add(who, { name: 'busy', feature_id: f.id })).status, 409);
  assert.equal(tasks().length, 4);
});
