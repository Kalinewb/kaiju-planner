import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { MAX_PICTURE_BYTES } from '../server/pictures.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const BULK_MAX = 5 * 1024 * 1024;
const PICTURE_WORDS = 'This picture is over 10 MB, so it was not added. Make it smaller (for example save it as JPEG) and add it again.';
const BULK_WORDS = 'This import is over 5 MB, so nothing was imported. Send it in smaller parts, for example fewer documents at a time.';

function png(size: number) {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
  return bytes;
}

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const filesDir = join(tempDir('kaiju-limit-'), 'files');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir });
  const raw = async (p: string, body: BodyInit, h: Record<string, string> = {}) => app.request(p, { method: 'POST', headers: { 'x-forwarded-for': '192.168.1.5', ...h }, body });
  const login = await raw('/api/auth/login', JSON.stringify({ password: 'correct horse battery' }), { 'content-type': 'application/json' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const made = await raw('/api/tokens', JSON.stringify({ name: 't', scope: 'drafts' }), { cookie, 'content-type': 'application/json' });
  const drafts = { authorization: `Bearer ${(await made.json() as { token: string }).token}` };
  const count = (table: 'files' | 'entities') => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const saved = () => (existsSync(filesDir) ? readdirSync(filesDir).length : 0);
  const who: Record<string, string>[] = [{ cookie }, drafts];
  return { raw, who, count, saved };
}

/** The same request with and without a declared length: the server checks the two differently. */
const lengths = (h: Record<string, string>, size: number) => [h, { ...h, 'content-length': String(size) }];

test('POST /api/files: over 10 MB is 413 in plain words and nothing is saved', async () => {
  const { raw, who, count, saved } = await setup();
  const big = png(MAX_PICTURE_BYTES + 1);
  for (const h of who) for (const hdr of lengths(h, big.length)) {
    const r = await raw('/api/files', big, hdr);
    assert.equal(r.status, 413);
    assert.deepEqual(await r.json(), { error: PICTURE_WORDS });
  }
  assert.equal(count('files'), 0);
  assert.equal(saved(), 0);
});

test('POST /api/files: a picture of exactly the limit is still accepted', async () => {
  const { raw, who, count, saved } = await setup();
  const exact = png(MAX_PICTURE_BYTES);
  for (const hdr of lengths(who[0]!, exact.length)) assert.equal((await raw('/api/files', exact, hdr)).status, 201);
  assert.equal(count('files'), 2);
  assert.equal(saved(), 2);
});

test('POST /api/bulk: over 5 MB is 413 in plain words and nothing is imported', async () => {
  const { raw, who, count } = await setup();
  const big = JSON.stringify({ project: { name: 'Too big' }, extra: 'x'.repeat(BULK_MAX) });
  for (const h of who) for (const hdr of lengths({ ...h, 'content-type': 'application/json' }, Buffer.byteLength(big))) {
    const r = await raw('/api/bulk', big, hdr);
    assert.equal(r.status, 413);
    assert.deepEqual(await r.json(), { error: BULK_WORDS });
  }
  assert.equal(count('entities'), 0);
});
