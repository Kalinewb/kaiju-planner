// The AI team may approve, so the server never says it was the owner who did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

test('refusing to change an approved record does not say who approved it', () => {
  const store = new Store(openDb(':memory:'));
  const id = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
  store.approve(id);
  assert.throws(() => store.assertAiMayEdit(id, ['name']), { status: 409, message: '"Garden" has been approved, so Claude cannot change it. Make the change in the app.' });
});

test('refusing a brief from a weaker token does not say who approves briefs', async () => {
  const db = openDb(':memory:'); const auth = new Auth(db);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  for (const scope of ['drafts', 'manager'] as const) {
    const { token } = new ApiTokens(db).create(scope, scope);
    const r = await app.request('/api/entities', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', authorization: `Bearer ${token}` }, body: JSON.stringify({ kind: 'brief', data: { name: 'B' } }) });
    assert.equal(r.status, 403, scope);
    assert.equal(((await r.json()) as { error: string }).error, `Briefs are made and approved in the app (or with an "admin" or "full" token; this one is "${scope}").`);
  }
});
