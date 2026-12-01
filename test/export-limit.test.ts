// An export larger than an import accepts is saved, but Settings says not to count on it and offers one project at a
// time. The limit is one shared number; tests lower it rather than build 50 MB files.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { IMPORT_MAX_BYTES, megabytes, overImportLimit } from '../shared/importLimit.ts';
import { api, setUnauthorizedHandler } from '../web/src/api.ts';
import { exportFileName, saveExport } from '../web/src/export-file.ts';

const realFetch = globalThis.fetch;
const made: string[] = [];
afterEach(() => {
  globalThis.fetch = realFetch; setUnauthorizedHandler(() => {});
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
/** A picture padded to a size, so that a project's file has a known weight. */
const picture = (bytes: number) => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length)]);

/** A planner that the web app's own requests reach, as a logged-in browser. */
async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-limit-'));
  made.push(dataDir);
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(dataDir, 'files') });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const sent: number[] = []; // the size of every body the web app sent
  globalThis.fetch = async (url, init) => {
    const size = Buffer.byteLength(String(init?.body ?? ''));
    if (init?.body !== undefined) sent.push(size);
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), 'content-length': String(size), ...from, cookie } });
  };
  /** A project with one screenshot of about `bytes` bytes, a relationship and a comment. */
  const project = async (name: string, bytes: number) => {
    const p = store.create({ kind: 'project', data: { name } });
    const up = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': 'screen.png' }, body: new Uint8Array(picture(bytes)) });
    assert.equal(up.status, 201);
    const shot = store.create({ kind: 'shot', project_id: p.id, data: { name: `${name} screen`, file: (await up.json()).id } });
    const feature = store.create({ kind: 'feature', project_id: p.id, data: { name: `${name} feature` } });
    await api.addLink({ project_id: p.id, from_id: feature.id, to_id: shot.id, type: 'related_to' });
    await api.addComment(feature.id, 'Café ☕ — 日本語');
    return p;
  };
  const saved: { name: string; file: Blob }[] = [];
  const steps = { fetchFile: api.exportFile, save: (file: Blob, name: string) => { saved.push({ name, file }); } };
  return { app, store, project, saved, steps, sent };
}

test('export limit: a file at the limit is accepted, one byte more is not', () => {
  assert.equal(IMPORT_MAX_BYTES, 50 * 1024 * 1024);
  assert.equal(overImportLimit(IMPORT_MAX_BYTES), false);
  assert.equal(overImportLimit(IMPORT_MAX_BYTES + 1), true);
  assert.equal(megabytes(IMPORT_MAX_BYTES), '50 MB');
  assert.equal(megabytes(IMPORT_MAX_BYTES + 1), '50.1 MB'); // never "50 MB is over 50 MB"
});

test('export limit: the planner refuses an import at exactly the size Settings warns about', async () => {
  const p = await planner();
  const { token } = await api.createToken('Laptop', 'admin');
  // Only the declared length matters to the limit, so no large body is needed.
  const send = (size: number) => p.app.request('/api/import', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(size), 'x-forwarded-for': '192.168.1.5' }, body: '{}' });
  assert.equal((await send(IMPORT_MAX_BYTES + 1)).status, 413);
  assert.equal((await send(IMPORT_MAX_BYTES)).status, 400); // read, and refused only for not being an export
});

test('export limit: an export under the limit is saved without a warning', async () => {
  const p = await planner();
  await p.project('Shop', 1000);
  const r = await saveExport(p.steps);
  assert.equal(r.tone, 'ok', r.message);
  assert.equal(p.saved.length, 1);
  assert.equal(r.message, `Your export is ready. Look for “${p.saved[0].name}” in your downloads.`);
  // exactly at the limit still imports, so it is not warned about
  assert.equal((await saveExport(p.steps, undefined, p.saved[0].file.size)).tone, 'ok');
});

test('export limit: an export over the limit is saved and reported, with what to do', async () => {
  const p = await planner();
  await p.project('Shop', 1_200_000);
  const r = await saveExport(p.steps, undefined, 1024 * 1024);
  assert.equal(r.tone, 'too-large');
  assert.equal(p.saved.length, 1); // the data is still handed over
  assert.match(r.message, /^Do not count on this file as a backup: “kaiju-planner-export-\d{4}-\d\d-\d\d\.json” is 1\.6 MB, and your planner can only import files up to 1 MB\./);
  assert.match(r.message, /Use “Export one project” below to save each project on its own, and keep every file\.$/);
});

test('export limit: a single project over the limit says whom to ask, not to export it one by one', async () => {
  const p = await planner();
  const shop = await p.project('Shop', 1_200_000);
  const r = await saveExport(p.steps, shop, 1024 * 1024);
  assert.equal(r.tone, 'too-large');
  assert.match(r.message, /Ask whoever set up your planner to back up the whole planner, so “Shop” stays safe\.$/);
  assert.ok(!r.message.includes('Export one project'), r.message);
});

test('export limit: when everything is too large, each project file is under the limit and imports', async () => {
  const p = await planner();
  const projects = [await p.project('Shop', 600_000), await p.project('Blog', 600_000), await p.project('Café 日本', 600_000)];
  const limit = 1024 * 1024;
  assert.equal((await saveExport(p.steps, undefined, limit)).tone, 'too-large');
  p.saved.length = 0;
  for (const project of projects) assert.equal((await saveExport(p.steps, project, limit)).tone, 'ok');
  assert.equal(new Set(p.saved.map((s) => s.name)).size, 3); // the files can be told apart
  for (const [i, { file }] of p.saved.entries()) {
    const text = await file.text();
    const r = await api.importFile(JSON.parse(text));
    // What was measured is what Settings sends back, so the warning and the refusal agree.
    assert.equal(p.sent.at(-1), file.size);
    assert.equal(r.projects.length, 1);
    assert.equal(r.imported, 3);
    assert.equal(r.pictures, 1);
    assert.match(p.store.get(r.projects[0]).title, new RegExp(`^${projects[i].title} \\(imported `));
    assert.equal(p.store.links(r.projects[0]).length, 1);
    assert.equal(p.store.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE project_id = ?').get(r.projects[0])!.n, 1);
  }
});

test('export limit: a file name keeps the project name, without characters a computer refuses', () => {
  const day = new Date('2026-03-04T10:00:00Z');
  assert.equal(exportFileName(undefined, day), 'kaiju-planner-export-2026-03-04.json');
  assert.equal(exportFileName('My shop: v2 / "new"', day), 'kaiju-planner-My-shop-v2-new-2026-03-04.json');
  assert.equal(exportFileName('Café 日本', day), 'kaiju-planner-Café-日本-2026-03-04.json');
  assert.equal(exportFileName('../..', day), 'kaiju-planner-project-2026-03-04.json');
});

test('export limit: a failed export saves nothing and says what to do', async () => {
  const saved: string[] = [];
  const run = () => saveExport({ fetchFile: api.exportFile, save: (_, name) => { saved.push(name); } });
  const failed = async (message: string) => assert.deepEqual(await run(), { tone: 'failed', message });
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await failed("Could not export. Can't reach your planner right now. Check your connection, then try again.");
  // a Wi-Fi sign-in page is not an export
  globalThis.fetch = async () => new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await failed('Could not export. Your planner did not answer properly. Wait a moment, then try again.');
  globalThis.fetch = async () => Response.json({ error: 'Something went wrong on the server.' }, { status: 500 });
  await failed('Could not export. Something went wrong on the server. Press the button to try again.');
  let loggedOut = 0;
  setUnauthorizedHandler(() => { loggedOut++; });
  globalThis.fetch = async () => Response.json({ error: 'Please log in.' }, { status: 401 });
  assert.equal((await run()).tone, 'failed');
  assert.equal(loggedOut, 1);
  assert.deepEqual(saved, []);
});

test('export limit: a download the browser refuses is not reported as ready', async () => {
  const r = await saveExport({ fetchFile: async () => new Blob(['{}']), save: () => { throw new Error('blocked'); } });
  assert.deepEqual(r, { tone: 'failed', message: 'Could not export. Your browser could not save the file. Reload the page, then try again.' });
});

test('export limit: Settings uses these exports, and shares the limit with the server', () => {
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('web/src/pages-misc.tsx'), /<ExportButtons>/);
  assert.ok(!read('web/src/pages-misc.tsx').includes('href="/api/export"'));
  const card = read('web/src/export-buttons.tsx');
  assert.match(card, /saveExport\(\{ fetchFile: api\.exportFile, save: downloadFile \}, project\)/);
  assert.match(card, /<summary [^>]*>Export one project<\/summary>/);
  assert.match(read('server/app.ts'), /maxSize: IMPORT_MAX_BYTES/);
});
