import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

// A logged-in owner, a project and two real drafts in it.
const setUp = async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => { const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) }); const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null }; };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const make = async (kind: string, name: string, project_id?: string): Promise<string> => (await call('POST', '/api/entities', { kind, project_id, data: { name } }, { cookie })).json.id;
  const pid = await make('project', 'P');
  const drafts = [await make('feature', 'First', pid), await make('feature', 'Second', pid)];
  const approveMany = (body: unknown) => call('POST', `/api/projects/${pid}/approve-many`, body, { cookie });
  const nothingApproved = () => { for (const id of drafts) assert.equal(store.get(id).approved, null); };
  return { store, call, cookie, drafts, approveMany, nothingApproved };
};

const unknownIds = (n: number) => Array.from({ length: n }, (_, i) => `unknown-${i}`);

test('approve many: 501 ids are refused and nothing is approved, not even the real drafts listed first', async () => {
  const { drafts, approveMany, nothingApproved } = await setUp();
  const r = await approveMany({ ids: [...drafts, ...unknownIds(501 - drafts.length)] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'Approve at most 500 at a time. Nothing was approved. Send the rest in a second request.');
  nothingApproved();
});

test('approve many: exactly 500 ids are accepted, and unknown ones are each skipped', async () => {
  const { approveMany, nothingApproved } = await setUp();
  const ids = unknownIds(500);
  const r = await approveMany({ ids });
  assert.equal(r.status, 200);
  assert.equal(r.json.approved, 0);
  assert.deepEqual(r.json.skipped.map((s: { id: string }) => s.id), ids);
  nothingApproved();
});

test('approve many: a list that is not all text, or no list, is refused and nothing is approved', async () => {
  const { drafts, approveMany, nothingApproved } = await setUp();
  const bodies = [{ ids: [1] }, { ids: [null] }, { ids: [{}] }, { ids: [drafts[0], 1] }, { ids: [drafts[0], null] }, { ids: [drafts[0], {}] }, {}];
  for (const body of bodies) {
    const r = await approveMany(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(typeof r.json.error === 'string' && r.json.error.trim(), JSON.stringify(body));
    nothingApproved();
  }
});

test('approve many: a draft with a blanked name is skipped and the named one is still approved', async () => {
  const { store, call, cookie, drafts, approveMany } = await setUp();
  const [unnamed, named] = drafts;
  assert.equal((await call('PATCH', `/api/entities/${unnamed}`, { data: { name: '' } }, { cookie })).status, 200);
  assert.equal(store.get(unnamed).title, '');
  const r = await approveMany({ ids: [unnamed, named] });
  assert.equal(r.status, 200);
  assert.equal(r.json.approved, 1);
  assert.deepEqual(r.json.ids, [named]);
  assert.equal(r.json.skipped.length, 1);
  assert.equal(r.json.skipped[0].id, unnamed);
  assert.match(r.json.skipped[0].reason, /^has no name/);
  assert.equal(store.get(unnamed).approved, null);
  assert.ok(store.get(named).approved);
});

test('approve many: an empty list is fine and approves nothing', async () => {
  const { approveMany, nothingApproved } = await setUp();
  const r = await approveMany({ ids: [] });
  assert.equal(r.status, 200);
  assert.equal(r.json.approved, 0);
  assert.deepEqual(r.json.skipped, []);
  nothingApproved();
});
