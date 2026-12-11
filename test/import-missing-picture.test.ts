// Screenshots can import without their picture (an older export file, or a picture that was already missing when it
// was exported). The planner counts them apart from skipped records, and Settings says to upload them again.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { importChosenFile, importDone } from '../web/src/import-message.ts';

const realFetch = globalThis.fetch;
const made: string[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-nopicture-'));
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
  const use = () => { globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } }); };
  const upload = async () => {
    const res = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': 'screen.png' }, body: new Uint8Array(PNG) });
    assert.equal(res.status, 201);
    return (await res.json()).id as string;
  };
  /** A project with one screenshot for each picture id. */
  const project = (...files: string[]) => {
    const p = store.create({ kind: 'project', data: { name: 'Shop' } });
    files.forEach((file, i) => store.create({ kind: 'shot', project_id: p.id, data: { name: `Shot ${i + 1}`, file } }));
    return p;
  };
  const exportFile = async () => (await app.request('/api/export', { headers: { ...from, cookie } })).json();
  const importFile = (file: unknown) => { use(); return api.importFile(file); };
  return { filesDir, upload, project, exportFile, importFile };
}

test('import missing picture: an older file without pictures counts each screenshot whose picture is not here', async () => {
  const from = await planner(); const to = await planner();
  from.project(await from.upload(), await from.upload(), '');
  const file = await from.exportFile();
  delete file.files; // what a planner from before pictures travelled in the file wrote
  const r = await to.importFile(file);
  assert.equal(r.without_picture, 2); // a screenshot that never had a picture is not counted
  assert.equal((r as unknown as { skipped: number }).skipped, 0, 'the screenshots are imported, not skipped');
  assert.equal(r.imported, 4);
});

test('import missing picture: a picture that was missing on disk at export is reported, the others are not', async () => {
  const from = await planner(); const to = await planner();
  const gone = await from.upload();
  from.project(await from.upload(), gone);
  rmSync(join(from.filesDir, gone));
  const r = await to.importFile(await from.exportFile());
  assert.equal(r.without_picture, 1);
  assert.equal(r.pictures, 1);
});

test('import missing picture: an older file imported where the pictures still are reports nothing', async () => {
  const p = await planner();
  const kept = await p.upload(); const gone = await p.upload();
  p.project(kept, gone);
  const file = await p.exportFile();
  delete file.files;
  assert.equal((await p.importFile(file)).without_picture, 0);
  rmSync(join(p.filesDir, gone)); // listed in the database, gone from disk
  assert.equal((await p.importFile(file)).without_picture, 1);
});

test('import missing picture: Settings says how many, and what to do, in plain words', async () => {
  const from = await planner(); const to = await planner();
  from.project(await from.upload(), await from.upload());
  const file = await from.exportFile();
  delete file.files;
  const text = JSON.stringify(file);
  const msg = await importChosenFile({ size: text.length, text: async () => text }, (d) => to.importFile(d));
  assert.equal(msg, 'Imported 3 records as 1 new project. Safety copy kept on the server. 2 screenshots arrived without their pictures, so upload them again: open Screenshots in the new project, press Add pictures, then delete the old entries that show no picture.');
  assert.equal(importDone({ imported: 2, without_picture: 1, projects: ['A'] }), 'Imported 2 records as 1 new project. Safety copy kept on the server. 1 screenshot arrived without its picture, so upload it again: open Screenshots in the new project, press Add pictures, then delete the old entry that shows no picture.');
  assert.equal(importDone({ imported: 2, without_picture: 0, projects: ['A'] }), 'Imported 2 records as 1 new project. Safety copy kept on the server.');
});
