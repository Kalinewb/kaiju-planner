import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('/api/deploy-status: nothing recorded yet', async () => {
  const r = await make({ deployStatusPath: '/nonexistent/last-result.json' }).request('/api/deploy-status');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { result: 'none', commit: null, previous: null, running: HASH });
});

test('/api/deploy-status reveals only the result and commit hashes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-ds-'));
  const p = join(dir, 'last-result.json');
  writeFileSync(p, JSON.stringify({ result: 'failed', commit: 'b'.repeat(40), previous: HASH, reason: 'secret detail', log: '/var/lib/x', time: 'now' }));
  const body = await (await make({ deployStatusPath: p }).request('/api/deploy-status')).json();
  assert.deepEqual(body, { result: 'failed', commit: 'b'.repeat(40), previous: HASH, running: HASH });
});

test('/api/deploy-status ignores junk in the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-ds-'));
  const p = join(dir, 'last-result.json');
  writeFileSync(p, JSON.stringify({ result: '<script>', commit: '../../etc/passwd', previous: 5 }));
  assert.deepEqual(await (await make({ deployStatusPath: p }).request('/api/deploy-status')).json(), { result: 'none', commit: null, previous: null, running: HASH });
  writeFileSync(p, 'not json');
  assert.equal((await make({ deployStatusPath: p }).request('/api/deploy-status')).status, 200);
});

test('the rest of the API still needs a login', async () => {
  assert.equal((await make().request('/api/entities')).status, 401);
});
