// Approving the text of a paused feature must not take it off hold: through both approve routes, with the owner's
// login and an admin token. Every other status still becomes Approved.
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
  const token = (scope: 'drafts' | 'manager' | 'admin'): Record<string, string> => ({ authorization: `Bearer ${new ApiTokens(db).create(scope, scope).token}` });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = (status: string) => {
    const f = store.create({ kind: 'feature', project_id: project.id, data: { name: `Feature ${status}`, description: 'First text' } });
    return f.status === status ? f : store.setStatus(f.id, status);
  };
  /** A feature that was approved, paused, then edited: Needs you lists it again. */
  const editedOnHold = () => {
    const f = feature('Idea');
    store.approve(f.id);
    store.setStatus(f.id, 'On hold');
    return store.update(f.id, { data: { description: 'Newer text' } });
  };
  const post = async (url: string, who: Record<string, string>, body?: unknown) => {
    const res = await app.request(url, { method: 'POST', headers: { ...from, ...who }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const routes = {
    approve: (id: string, who: Record<string, string>) => post(`/api/entities/${id}/approve`, who),
    'approve-many': (id: string, who: Record<string, string>) => post(`/api/projects/${project.id}/approve-many`, who, { ids: [id] }),
  };
  return { db, store, feature, editedOnHold, routes, owner, token };
}

for (const route of ['approve', 'approve-many'] as const) {
  for (const who of ['owner', 'admin'] as const) {
    test(`${route} as ${who}: the text of an on-hold feature is approved and it stays on hold`, async () => {
      const p = await planner();
      const auth = who === 'owner' ? p.owner : p.token('admin');
      const never = p.feature('On hold');
      const edited = p.editedOnHold();
      const earlier = edited.approved;
      for (const f of [never, edited]) {
        assert.equal((await p.routes[route](f.id, auth)).status, 200);
        const after = p.store.get(f.id);
        assert.equal(after.status, 'On hold');
        assert.deepEqual(after.approved, f.data);
        assert.ok(after.approved_at);
      }
      const revisions = p.db.prepare('SELECT data FROM revisions WHERE entity_id=?').all(edited.id) as { data: string }[];
      assert.deepEqual(revisions.map((r) => JSON.parse(r.data)), [earlier]);
      const logged = p.db.prepare("SELECT COUNT(*) AS n FROM history WHERE entity_id=? AND action='approved'").get(never.id) as { n: number };
      assert.equal(logged.n, 1);
      assert.equal(p.store.setStatus(never.id, 'Planned').status, 'Planned');
    });
  }

  test(`${route}: the other statuses still become Approved`, async () => {
    const p = await planner();
    for (const status of ['Idea', 'Proposed', 'Needs clarification', 'Under review']) {
      const f = p.feature(status);
      assert.equal((await p.routes[route](f.id, p.owner)).status, 200);
      assert.equal(p.store.get(f.id).status, 'Approved', status);
    }
  });

  test(`${route}: drafts and manager tokens are still refused for an on-hold feature`, async () => {
    const p = await planner();
    const f = p.feature('On hold');
    for (const scope of ['drafts', 'manager'] as const) {
      assert.equal((await p.routes[route](f.id, p.token(scope))).status, 403, scope);
    }
    assert.equal(p.store.get(f.id).approved, null);
    assert.equal(p.store.get(f.id).status, 'On hold');
  });
}
