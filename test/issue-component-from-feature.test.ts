// An issue given a feature and no component is stored under the feature's component.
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
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-icf-')); temps.push(dir);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(dir, 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null, cookie: r.headers.get('set-cookie') };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string) => {
    const { token } = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data });
  const a = make('part', { name: 'A' }).id, b = make('part', { name: 'B' }).id;
  const feature = make('feature', { name: 'F', part_id: a }).id;
  const loose = make('feature', { name: 'Loose' }).id;
  return { store, owner, mkToken, make, pid, a, b, feature, loose };
}

test('create: the owner and every token get the feature\'s component', async () => {
  const { owner, mkToken, pid, a, feature } = await setup();
  const callers = [['owner', owner], ['drafts', await mkToken('drafts')], ['admin', await mkToken('admin')]] as const;
  for (const [who, as] of callers) for (const part_id of [undefined, '']) {
    const r = await as('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: `${who} ${part_id}`, feature_id: feature, part_id } });
    assert.equal(r.status, 201, who);
    assert.equal(r.json.data.part_id, a, who);
    assert.equal(r.json.prov.part_id, r.json.prov.feature_id, who);
  }
});

test('edit: giving an issue a feature gives it the component, and says so in the history', async () => {
  const { store, owner, make, pid, a, feature } = await setup();
  const id = make('issue', { name: 'I' }).id;
  const r = await owner('PATCH', `/api/entities/${id}`, { data: { feature_id: feature } });
  assert.equal(r.json.data.part_id, a);
  assert.match((store.history(pid) as any[]).find((h) => h.entity_id === id && h.action === 'edited').summary, /Which component/);
});

test('edit: a drafts token may still correct the component that was filled for its feature', async () => {
  const { mkToken, make, b, feature } = await setup();
  const drafts = await mkToken('drafts');
  const id = make('issue', { name: 'I' }).id;
  await drafts('PATCH', `/api/entities/${id}`, { data: { feature_id: feature } });
  const r = await drafts('PATCH', `/api/entities/${id}`, { data: { part_id: b } });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.part_id, b);
});

test('a chosen component is kept on create and edit', async () => {
  const { owner, make, pid, b, feature } = await setup();
  const made = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'I', part_id: b, feature_id: feature } });
  assert.equal(made.json.data.part_id, b);
  const id = make('issue', { name: 'J', part_id: b }).id;
  assert.equal((await owner('PATCH', `/api/entities/${id}`, { data: { feature_id: feature } })).json.data.part_id, b);
});

test('a feature with no component changes nothing, and neither do other kinds', async () => {
  const { owner, make, pid, loose, feature } = await setup();
  const made = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'I', feature_id: loose } });
  assert.equal(made.json.data.part_id ?? '', '');
  const edited = await owner('PATCH', `/api/entities/${made.json.id}`, { data: { name: 'I2' } });
  assert.equal(edited.json.data.part_id ?? '', '');
  assert.equal(make('task', { name: 'T', feature_id: feature }).data.part_id ?? '', '');
});

test('a feature pointing at a component that is gone does not refuse the save', async () => {
  const { store, owner, pid, a, feature } = await setup();
  store.db.prepare('DELETE FROM entities WHERE id = ?').run(a);
  const r = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'I', feature_id: feature } });
  assert.equal(r.status, 201);
  assert.equal(r.json.data.part_id ?? '', '');
});

test('an unrelated edit does not take the place of a component that can still be restored', async () => {
  const { store, owner, make, b, feature } = await setup();
  const id = make('issue', { name: 'I', part_id: b, feature_id: feature }).id;
  const trashId = store.remove(b, true);
  const r = await owner('PATCH', `/api/entities/${id}`, { data: { name: 'I2' } });
  assert.equal(r.json.data.part_id, '');
  store.restore(trashId);
  assert.equal(store.get(id).data.part_id, b);
});
