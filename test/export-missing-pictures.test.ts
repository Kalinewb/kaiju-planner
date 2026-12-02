// An export that has to leave out pictures the planner no longer has says so: the server counts them in a header
// (the file itself is unchanged), and Settings tells the person how many and what to do.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { MISSING_PICTURES_HEADER, picturesFor, picturesWithMissing } from '../server/pictures.ts';
import { api } from '../web/src/api.ts';
import { saveExport } from '../web/src/export-file.ts';

const realFetch = globalThis.fetch;
const made: string[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-missing-'));
  made.push(dataDir);
  const filesDir = join(dataDir, 'files');
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  const upload = async () => {
    const res = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': 'screen.png' }, body: new Uint8Array(PNG) });
    assert.equal(res.status, 201);
    return (await res.json()).id as string;
  };
  const project = (name: string) => store.create({ kind: 'project', data: { name } });
  const shot = (project_id: string, name: string, file: string) => store.create({ kind: 'shot', project_id, data: { name, file } });
  const get = (path: string) => app.request(path, { headers: { ...from, cookie } });
  const saved: string[] = [];
  const save = async (project?: { id: string; title: string }, limit?: number) =>
    saveExport({ fetchFile: api.exportFile, save: (_, name) => { saved.push(name); } }, project, limit);
  return { db, store, filesDir, upload, project, shot, get, save, saved };
}

test('export missing pictures: the server counts what it had to leave out, and the file is the same as before', async () => {
  const p = await planner();
  const pr = p.project('Shop');
  const kept = await p.upload(); const gone = await p.upload(); const alsoGone = await p.upload();
  p.shot(pr.id, 'Kept', kept); p.shot(pr.id, 'Gone', gone); p.shot(pr.id, 'Gone twice', gone); p.shot(pr.id, 'Also gone', alsoGone);
  rmSync(join(p.filesDir, gone)); rmSync(join(p.filesDir, alsoGone));
  const res = await p.get('/api/export');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get(MISSING_PICTURES_HEADER), '2'); // a picture shown twice counts once
  const file = await res.json();
  assert.deepEqual(file.files.map((f: { id: string }) => f.id), [kept]);
  assert.ok(file.entities.length >= 4, 'every screenshot is still in the file');
});

test('export missing pictures: a picture with no record counts as missing, and a project export counts only its own', async () => {
  const p = await planner();
  const a = p.project('A'); const b = p.project('B');
  const x = await p.upload(); const y = await p.upload();
  p.shot(a.id, 'A shot', x); p.shot(b.id, 'B shot', y);
  p.db.prepare('DELETE FROM files WHERE id = ?').run(x);
  assert.equal((await p.get('/api/export')).headers.get(MISSING_PICTURES_HEADER), '1');
  assert.equal((await p.get(`/api/export?project=${a.id}`)).headers.get(MISSING_PICTURES_HEADER), '1');
  assert.equal((await p.get(`/api/export?project=${b.id}`)).headers.get(MISSING_PICTURES_HEADER), null);
});

test('export missing pictures: with every picture there, nothing is added and Settings says the export is ready', async () => {
  const p = await planner();
  const pr = p.project('Shop');
  p.shot(pr.id, 'Shot', await p.upload());
  const res = await p.get('/api/export');
  assert.equal(res.headers.get(MISSING_PICTURES_HEADER), null);
  assert.equal((await res.json()).files.length, 1);
  const r = await p.save();
  assert.equal(r.tone, 'ok');
  assert.match(r.message, /^Your export is ready\./);
  const { files, missing } = picturesWithMissing(p.db, p.filesDir, p.store.export().entities);
  assert.equal(files.length, 1); assert.equal(missing, 0);
  assert.deepEqual(picturesFor(p.db, p.filesDir, p.store.export().entities), files);
});

test('export missing pictures: Settings says how many are missing and what to do, not that the export is ready', async () => {
  const p = await planner();
  const pr = p.project('Shop');
  const one = await p.upload();
  p.shot(pr.id, 'Shot', one);
  rmSync(join(p.filesDir, one));
  const r = await p.save();
  assert.equal(r.tone, 'missing-pictures');
  assert.match(r.message, /^Your export is saved as “kaiju-planner-export-\d{4}-\d\d-\d\d\.json”, but it is not complete\. 1 picture is missing from your planner/);
  assert.match(r.message, /upload it again/);
  assert.match(r.message, /restore the “files” folder from a backup/);
  assert.match(r.message, /Then export again\.$/);
  assert.ok(!/ready/.test(r.message));
  assert.equal(p.saved.length, 1, 'the file is still saved');

  const two = await p.upload(); const three = await p.upload();
  p.shot(pr.id, 'Two', two); p.shot(pr.id, 'Three', three);
  rmSync(join(p.filesDir, two)); rmSync(join(p.filesDir, three));
  const many = await p.save({ id: pr.id, title: 'Shop' });
  assert.match(many.message, /3 pictures are missing from your planner, so the file leaves them out/);
  assert.match(many.message, /upload them again/);
});

test('export missing pictures: a file that is also too large says both, and still points to one project at a time', async () => {
  const p = await planner();
  const pr = p.project('Shop');
  const one = await p.upload();
  p.shot(pr.id, 'Shot', one);
  rmSync(join(p.filesDir, one));
  const r = await p.save(undefined, 10);
  assert.equal(r.tone, 'too-large');
  assert.match(r.message, /^1 picture is missing from your planner/);
  assert.match(r.message, /Do not count on this file as a backup/);
  assert.match(r.message, /Export one project/);
});

test('export missing pictures: the export button shows the warning in the warning style, as an alert', () => {
  const card = readFileSync(new URL('../web/src/export-buttons.tsx', import.meta.url), 'utf8');
  assert.match(card, /done\.tone === 'missing-pictures'/);
  assert.match(card, /role=\{done\.tone === 'ok' \? 'status' : 'alert'\}/);
});
