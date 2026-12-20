// After a restore from the Trash, say in plain words what is still waiting for another deleted record, and say what
// to do when a restore cannot happen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { restoredSentence } = await import('../web/src/pages-misc.tsx');

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, name: string, data: Record<string, string> = {}) => store.create({ kind, project_id: pid, data: { name, ...data } }).id;
  return { store, pid, add, del: (id: string) => store.remove(id, true) };
}

test('restoring a record whose partner is still in the trash names the partner', () => {
  const { store, add, del } = setup();
  const feature = add('feature', 'Login');
  const task = add('task', 'Add the button', { feature_id: feature });
  // The task goes first, still pointing at its feature, so it comes back first with the feature still in the trash.
  const tTask = del(task); const tFeature = del(feature);
  const back = store.restore(tTask);
  assert.deepEqual(back.waiting, ['Its "Related feature" is empty for now. It comes back once the feature "Login" is restored.']);
  assert.equal(store.get(task).data.feature_id, '');
  // Restoring the feature then makes the connection, and nothing is waiting.
  const done = store.restore(tFeature);
  assert.equal(done.waiting, undefined);
  assert.equal(store.get(task).data.feature_id, feature);
});

test('restoring the record that others pointed at names the other deleted record', () => {
  const { store, add, del } = setup();
  const feature = add('feature', 'Login');
  const task = add('task', 'Add the button', { feature_id: feature });
  const tFeature = del(feature); const tTask = del(task);
  const back = store.restore(tFeature);
  assert.equal(back.waiting?.length, 1);
  assert.match(back.waiting![0], /task "Add the button".*feature "Login".*once the task "Add the button" is restored\./);
  const done = store.restore(tTask);
  assert.equal(done.waiting, undefined);
  assert.equal(store.get(task).data.feature_id, feature);
});

test('a relationship that has to wait is named, and says which record to restore', () => {
  const { store, pid, add, del } = setup();
  const a = add('feature', 'Search'); const b = add('feature', 'Login');
  store.addLink({ project_id: pid, from_id: a, to_id: b, type: 'depends_on', note: '' });
  const ta = del(a); const tb = del(b);
  const back = store.restore(ta);
  assert.deepEqual(back.waiting, ['Its relationship with the feature "Login" comes back once that is restored.']);
  assert.equal(store.links(pid).length, 0);
  assert.equal(store.restore(tb).waiting, undefined);
  assert.equal(store.links(pid).length, 1);
});

test('a plain restore has nothing waiting and no extra field', () => {
  const { store, add, del } = setup();
  const t = del(add('feature', 'Login'));
  assert.equal('waiting' in store.restore(t), false);
});

test('something deleted for good is not named as waiting', () => {
  const { store, add, del } = setup();
  const feature = add('feature', 'Login');
  const task = add('task', 'Add the button', { feature_id: feature });
  const tTask = del(task); const tFeature = del(feature);
  store.purgeTrash(tFeature);
  const back = store.restore(tTask);
  assert.equal(back.waiting, undefined);
});

test('the old restore errors are gone and the new ones say what to do', () => {
  const { store, add, del } = setup();
  const feature = add('feature', 'Login');
  const t = del(feature);
  // The same id comes back some other way (an import), so the entry in the trash has nothing left to restore.
  const row = store.db.prepare('SELECT payload FROM trash WHERE id = ?').get(t) as { payload: string };
  const e = (JSON.parse(row.payload) as { entities: Record<string, any>[] }).entities[0];
  store.db.prepare('INSERT INTO entities (id,project_id,kind,status,title,data,prov,flags,approved,approved_at,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(e.id, e.project_id, e.kind, e.status, e.title, e.data, e.prov, e.flags, e.approved, e.approved_at, e.sort, e.created_at, e.updated_at);
  assert.throws(() => store.restore(t), (x: any) => x.status === 409
    && x.message === 'The feature "Login" is already back, so there is nothing to restore. You can delete this entry from the trash.');
  assert.doesNotMatch(readFileSync(new URL('../server/store.ts', import.meta.url), 'utf8'), /Something with that id exists again/);
});

test('the Trash message says it worked and lists what is waiting', () => {
  assert.equal(restoredSentence('Login'), 'Restored “Login”.');
  assert.equal(restoredSentence('', []), 'Restored “Untitled”.');
  assert.equal(restoredSentence('Login', ['Its relationship with the feature "Search" comes back once that is restored.']),
    'Restored “Login”. Still waiting: Its relationship with the feature "Search" comes back once that is restored. Restore that from this page too.');
});

test('the API answer carries the waiting list, and only when something waits', async () => {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const headers = { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'Login' } }).id;
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'Add the button', feature_id: feature } }).id;
  const tFeature = store.remove(feature, true); const tTask = store.remove(task, true);
  const first = await (await app.request(`/api/trash/${tFeature}/restore`, { method: 'POST', headers })).json() as any;
  assert.equal(first.id, feature);
  assert.equal(first.waiting.length, 1);
  const second = await (await app.request(`/api/trash/${tTask}/restore`, { method: 'POST', headers })).json() as any;
  assert.equal(second.waiting, undefined);
  // Restoring the same entry again keeps its old, plain message.
  const again = await app.request(`/api/trash/${tTask}/restore`, { method: 'POST', headers });
  assert.equal(again.status, 409);
  assert.equal((await again.json() as any).error, 'That item was already restored.');
});
