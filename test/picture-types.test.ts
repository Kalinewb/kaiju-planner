// WEBP pictures are accepted by their bytes and travel through export and import; RIFF alone is not enough.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy } from '../server/backup.ts';

const made: string[] = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });

/** A RIFF file: "RIFF", the length of what follows, the form type, then the rest. */
const riff = (form: string, rest: string) => {
  const body = Buffer.from(form + rest, 'latin1');
  const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
};
const WEBP = riff('WEBP', 'VP8 \x00\x01\x80\xff'); // bytes above 0x7f catch any text conversion on the way
const WEBP_SHORTEST = riff('WEBP', 'VP8 ');
const WAVE = riff('WAVE', 'fmt \x10\x00\x00\x00');
const WEBP_CUT = riff('WEBP', 'VP8');

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-webp-'));
  made.push(dataDir);
  const filesDir = join(dataDir, 'files');
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir, safetyCopy: () => safetyCopy(db, dataDir, filesDir) });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const headers = { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) => {
    const text = JSON.stringify(body);
    return app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }, body: text });
  };
  const upload = (bytes: Buffer) => app.request('/api/files', { method: 'POST', headers: { ...headers, 'x-filename': 'screen.webp', 'content-length': String(bytes.length) }, body: new Uint8Array(bytes) });
  const onDisk = () => (existsSync(filesDir) ? readdirSync(filesDir) : []);
  const rows = () => db.prepare('SELECT id FROM files').all();
  /** The picture comes back with the same bytes, named as WEBP. */
  const served = async (id: string, bytes: Buffer) => {
    const res = await get(`/api/files/${id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  };
  return { store, get, post, upload, onDisk, rows, served };
}

test('picture types: a WEBP picture uploads and comes back unchanged', async () => {
  const p = await planner();
  assert.equal(WEBP_SHORTEST.length, 16); // the least a picture may be
  for (const bytes of [WEBP, WEBP_SHORTEST]) {
    const res = await p.upload(bytes);
    assert.equal(res.status, 201);
    const added = await res.json();
    assert.equal(added.mime, 'image/webp');
    await p.served(added.id, bytes);
  }
});

test('picture types: a WEBP screenshot survives export and import', async () => {
  const p = await planner();
  const project = p.store.create({ kind: 'project', data: { name: 'Shop' } }).id;
  const { id } = await (await p.upload(WEBP)).json();
  p.store.create({ kind: 'shot', project_id: project, data: { name: 'Checkout', file: id } });

  const exported = await p.get(`/api/export?project=${project}`);
  assert.equal(exported.status, 200);
  const file = await exported.json();
  assert.deepEqual(file.files, [{ id, mime: 'image/webp', name: 'screen.webp', data: WEBP.toString('base64') }]);

  const res = await p.post('/api/import', file);
  const result = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result));
  assert.equal(result.pictures, 1);
  const [shot] = p.store.list({ project_id: result.projects[0], kind: 'shot' });
  assert.notEqual(shot.data.file, id); // the restored copy, not the original
  await p.served(shot.data.file as string, WEBP);
});

test('picture types: other RIFF files and a cut-off WEBP are refused, and nothing is saved', async () => {
  const p = await planner();
  assert.ok(WAVE.length >= 16); // refused for what it is, not for being short
  assert.equal(WEBP_CUT.length, 15);
  for (const [what, bytes] of [['a WAVE sound file', WAVE], ['a cut-off WEBP', WEBP_CUT]] as const) {
    const res = await p.upload(bytes);
    assert.equal(res.status, 400, what);
    assert.equal((await res.json()).error, 'Only PNG, JPEG, GIF and WEBP pictures are accepted (SVG is not).', what);
    assert.deepEqual(p.onDisk(), [], what);
    assert.deepEqual(p.rows(), [], what);
  }
});
