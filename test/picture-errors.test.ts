import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const GONE = 'That picture was not found. It may have been deleted, or it was not kept when this planner was restored. Add the picture again.';

async function setup(keepPictures = true) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-files-')); temps.push(dir);
  const filesDir = join(dir, 'files');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: keepPictures ? filesDir : undefined });
  const raw = async (m: string, p: string, body?: BodyInit, h: Record<string, string> = {}) => app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', ...h }, body });
  const login = await raw('POST', '/api/auth/login', JSON.stringify({ password: 'correct horse battery' }), { 'content-type': 'application/json' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  return { db, raw, cookie, filesDir };
}

async function assertGone(r: Response) {
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: GONE, code: 'not_found' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
}

test('a picture that was never uploaded says to add it again', async () => {
  const { raw, cookie } = await setup();
  await assertGone(await raw('GET', '/api/files/00000000-0000-4000-8000-000000000000', undefined, { cookie }));
});

test('a listed picture whose file is gone from disk says to add it again', async () => {
  const { raw, cookie, filesDir } = await setup();
  const { id } = await (await raw('POST', '/api/files', PNG, { cookie })).json() as { id: string };
  unlinkSync(join(filesDir, id));
  await assertGone(await raw('GET', `/api/files/${id}`, undefined, { cookie }));
});

test('a listed id that is not a picture id is refused even when its file exists', async () => {
  const { db, raw, cookie, filesDir } = await setup();
  // The file is really there, so only the check on the shape of the id can refuse it.
  mkdirSync(filesDir, { recursive: true });
  writeFileSync(join(filesDir, 'not-an-id'), PNG);
  db.prepare('INSERT INTO files (id,mime,size,name,created_at) VALUES (?,?,?,?,?)').run('not-an-id', 'image/png', PNG.length, '', new Date().toISOString());
  await assertGone(await raw('GET', '/api/files/not-an-id', undefined, { cookie }));
});

test('an upload with nowhere to keep pictures says who to ask', async () => {
  const { db, raw, cookie, filesDir } = await setup(false);
  const r = await raw('POST', '/api/files', PNG, { cookie });
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: 'This planner has no place to keep pictures, so the picture was not added. Ask whoever set up your planner to check its "files" folder, then try again.' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(existsSync(filesDir), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM files').get()!.n, 0);
});

test('without a login neither route says anything about pictures', async () => {
  const { raw } = await setup(false);
  assert.equal((await raw('GET', '/api/files/00000000-0000-4000-8000-000000000000')).status, 401);
  assert.equal((await raw('POST', '/api/files', PNG)).status, 401);
});
