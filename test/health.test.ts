import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const HASH = 'a'.repeat(40);
function make(extra: Record<string, unknown> = {}) {
  const db = openDb(':memory:');
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  return createApp({ store: new Store(db), auth, version: '1.2.3', commit: HASH, ...extra });
}

test('/api/health works without a login and shows only version and commit', async () => {
  const r = await make().request('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, version: '1.2.3', commit: HASH });
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('the rest of the API still needs a login', async () => {
  assert.equal((await make().request('/api/entities')).status, 401);
});
