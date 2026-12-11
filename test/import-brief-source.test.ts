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

const PW = 'correct horse battery';

// A project with an approved brief (and an earlier approved version) on a feature, and a brief on a task.
async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-impbrief-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null, text: t, cookie: r.headers.get('set-cookie') };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const token = (await owner('POST', '/api/tokens', { name: 'admin bot', scope: 'admin' })).json.token;
  const bot = (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });

  const project = store.create({ kind: 'project', data: { name: 'Shop' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Checkout' } });
  const task = store.create({ kind: 'task', project_id: project.id, data: { name: 'Build the button' } });
  const onFeature = store.create({ kind: 'brief', project_id: project.id, data: { name: 'Feature brief', text: '# First', source_id: feature.id } });
  store.approve(onFeature.id);
  store.update(onFeature.id, { data: { text: '# Second' } });
  store.approve(onFeature.id);
  const onTask = store.create({ kind: 'brief', project_id: project.id, data: { name: 'Task brief', text: '# Task', source_id: task.id } });
  assert.equal(store.revisions(onFeature.id).length, 1);

  const exported = async () => {
    const r = await owner('GET', `/api/export?project=${project.id}`);
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  const records = () => [project, feature, task, onFeature, onTask].map((e) => ({ ...store.get(e.id), revisions: store.revisions(e.id) }));
  return { store, owner, bot, exported, records, feature, task, onFeature, onTask };
}

function imported(store: Store, projectId: string) {
  const one = (kind: 'feature' | 'task' | 'brief', title: string) => {
    const found = store.list({ project_id: projectId, kind }).find((e) => e.title === title);
    assert.ok(found, title);
    return found;
  };
  return { feature: one('feature', 'Checkout'), task: one('task', 'Build the button'), onFeature: one('brief', 'Feature brief'), onTask: one('brief', 'Task brief') };
}

test('your own import keeps briefs on their feature or task, in data, approved, earlier versions and history', async () => {
  const { store, owner, exported, records, feature, task } = await setup();
  const before = records();
  const r = await owner('POST', '/api/import', await exported());
  assert.equal(r.status, 200, r.text);
  const copy = imported(store, r.json.projects[0]);
  assert.notEqual(copy.feature.id, feature.id);
  assert.notEqual(copy.task.id, task.id);
  assert.equal(copy.onFeature.data.source_id, copy.feature.id);
  assert.equal(copy.onFeature.approved!.source_id, copy.feature.id);
  assert.deepEqual(store.revisions(copy.onFeature.id).map((v: any) => v.data.source_id), [copy.feature.id]);
  assert.equal(copy.onTask.data.source_id, copy.task.id);
  const history = (await owner('GET', `/api/projects/${r.json.projects[0]}/history`)).text;
  assert.ok(history.includes(copy.feature.id), 'history names the new feature');
  assert.ok(!history.includes(feature.id) && !history.includes(task.id), 'history names no original record');
  assert.deepEqual(records(), before);
});

test('a token import keeps briefs on their feature or task, still unapproved', async () => {
  const { store, bot, exported, records } = await setup();
  const before = records();
  const r = await bot('POST', '/api/import', await exported());
  assert.equal(r.status, 200, r.text);
  const copy = imported(store, r.json.projects[0]);
  assert.equal(copy.onFeature.data.source_id, copy.feature.id);
  assert.equal(copy.onTask.data.source_id, copy.task.id);
  assert.equal(copy.onFeature.approved, null);
  assert.deepEqual(records(), before);
});

test('a brief whose feature or task is not in the file imports with its value unchanged', async () => {
  for (const who of ['owner', 'bot'] as const) {
    const t = await setup();
    const file = await t.exported();
    file.entities = file.entities.filter((e: any) => e.id !== t.feature.id && e.id !== t.task.id);
    const r = await t[who]('POST', '/api/import', file);
    assert.equal(r.status, 200, r.text);
    const briefs = t.store.list({ project_id: r.json.projects[0], kind: 'brief' });
    const of = (title: string) => briefs.find((e) => e.title === title)!;
    assert.equal(of('Feature brief').data.source_id, t.feature.id, who);
    assert.equal(of('Task brief').data.source_id, t.task.id, who);
  }
});
