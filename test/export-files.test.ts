// Export files carry the screenshots' pictures, and an import restores them: all or nothing, under names the
// planner makes, from checked image bytes only. Older files without pictures import as they always did.
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store, PICTURES_NOT_SAVED } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy } from '../server/backup.ts';
import { PICTURE_DAMAGED, PICTURE_TOO_LARGE, PICTURES_NOT_A_LIST } from '../server/pictures.ts';
import { api } from '../web/src/api.ts';
import { importDone, importFailed } from '../web/src/import-message.ts';

const realFetch = globalThis.fetch;
const made: string[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Real image headers, padded to the 16 bytes a picture needs at least.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 9]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00\x2c\x00\x00\x00', 'latin1');

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-export-'));
  made.push(dataDir);
  const filesDir = join(dataDir, 'files');
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const hooks = { afterCopy: () => {} }; // lets a test break something between the safety copy and the import
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir, safetyCopy: () => { const at = safetyCopy(db, dataDir, filesDir); hooks.afterCopy(); return at; } });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const raw: string | Uint8Array<ArrayBuffer> | undefined = body instanceof Uint8Array ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body);
    const res = await app.request(path, { method, headers: { ...from, cookie, ...(raw && !(raw instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-length': String(raw.length) } : {}) }, body: raw });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, type, json: type.includes('json') ? await res.json() : null, bytes: type.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
  };
  // What Settings does with a chosen file: the browser says how long the body is, which the size limit reads first.
  const settingsImport = async (text: string) => {
    globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), 'content-length': String(Buffer.byteLength(String(init?.body ?? ''))), ...from, cookie } });
    try { return importDone(await api.importFile(JSON.parse(text))); } catch (e) { return importFailed(e); } finally { globalThis.fetch = realFetch; }
  };
  const upload = async (bytes: Buffer, name = 'screen.png') => {
    const res = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': name }, body: new Uint8Array(bytes) });
    assert.equal(res.status, 201);
    return (await res.json()).id as string;
  };
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const shot = (project_id: string, name: string, file: string) => store.create({ kind: 'shot', project_id, data: { name, file } });
  const onDisk = () => (existsSync(filesDir) ? readdirSync(filesDir).sort() : []);
  const fileRows = () => store.db.prepare('SELECT id, mime, size, name FROM files ORDER BY id').all();
  const copies = () => (existsSync(join(dataDir, 'pre-import-copies')) ? readdirSync(join(dataDir, 'pre-import-copies')).filter((f) => f.endsWith('.db')) : []);
  /** Everything an import could change. */
  const state = () => JSON.stringify({ entities: store.export().entities, rows: fileRows(), disk: onDisk(), bytes: onDisk().map((f) => readFileSync(join(filesDir, f)).toString('base64')) });
  return { dataDir, filesDir, db, store, hooks, call, settingsImport, upload, project, shot, onDisk, fileRows, copies, state };
}

type Planner = Awaited<ReturnType<typeof planner>>;

/** An export file of one project with one screenshot, ready to be changed by a test. */
async function exported(p: Planner) {
  const pid = p.project('Shop');
  const id = await p.upload(PNG);
  p.shot(pid, 'Checkout', id);
  const file = (await p.call('GET', `/api/export?project=${pid}`)).json;
  return { pid, id, file };
}

/** The import must be refused with these words, and leave records, pictures and the safety copies as they were. */
async function refusedUnchanged(p: Planner, file: unknown, status: number, error: string, copyFirst = false) {
  const before = p.state(); const copies = p.copies();
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.equal(r.json.error, error);
  assert.equal(p.state(), before);
  // Refused before the safety copy, unless the import got as far as making one.
  assert.equal(p.copies().length, copies.length + (copyFirst ? 1 : 0));
}

test('export files: an export holds the pictures of its screenshots, and nothing else', async () => {
  const p = await planner();
  const shop = p.project('Shop'); const blog = p.project('Blog');
  const a = await p.upload(PNG, 'checkout.png'); const b = await p.upload(JPEG, 'cart.jpg'); const other = await p.upload(GIF);
  p.shot(shop, 'Checkout', a); p.shot(shop, 'Cart', b); p.shot(shop, 'Same picture again', a); p.shot(blog, 'Header', other);
  await p.upload(PNG); // uploaded, but no screenshot shows it
  const file = (await p.call('GET', `/api/export?project=${shop}`)).json;
  assert.equal(file.version, 1); // older planners still read the file; they skip the pictures
  assert.deepEqual(file.files.map((f: any) => f.id).sort(), [a, b].sort());
  const one = file.files.find((f: any) => f.id === a);
  assert.deepEqual(one, { id: a, mime: 'image/png', name: 'checkout.png', data: PNG.toString('base64') });
  assert.equal((await p.call('GET', '/api/export')).json.files.length, 3);
});

test('export files: a picture missing from the server is left out, and the export still works', async () => {
  const p = await planner();
  const pid = p.project('Shop');
  const kept = await p.upload(PNG); const gone = await p.upload(JPEG);
  p.shot(pid, 'Kept', kept); p.shot(pid, 'Gone', gone);
  rmSync(join(p.filesDir, gone));
  const r = await p.call('GET', '/api/export');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.files.map((f: any) => f.id), [kept]);
});

test('export files: an import restores the pictures under new names the planner makes', async () => {
  const p = await planner();
  const pid = p.project('Shop');
  const a = await p.upload(PNG, 'checkout.png'); const b = await p.upload(JPEG, 'cart.jpg');
  p.shot(pid, 'Checkout', a); p.shot(pid, 'Cart', b); p.shot(pid, 'Checkout again', a);
  const file = (await p.call('GET', `/api/export?project=${pid}`)).json;
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.pictures, 2); assert.equal(r.json.skipped, 0); assert.equal(r.json.imported, 4);
  const shots = p.store.list({ project_id: r.json.projects[0], kind: 'shot' });
  const byName = Object.fromEntries(shots.map((s) => [s.title, s.data.file]));
  assert.ok(![a, b].includes(byName.Checkout) && ![a, b].includes(byName.Cart));
  assert.equal(byName['Checkout again'], byName.Checkout); // one picture shown twice stays one picture
  for (const [name, bytes, mime] of [['Checkout', PNG, 'image/png'], ['Cart', JPEG, 'image/jpeg']] as const) {
    const got = await p.call('GET', `/api/files/${byName[name]}`);
    assert.equal(got.status, 200); assert.equal(got.type, mime); assert.deepEqual(got.bytes, bytes);
  }
  assert.equal(p.onDisk().length, 4);
  assert.equal((p.db.prepare('SELECT name FROM files WHERE id = ?').get(byName.Cart) as { name: string }).name, 'cart.jpg');
  // the original pictures are untouched
  assert.deepEqual(readFileSync(join(p.filesDir, a)), PNG);
  const shown = p.store.list({ project_id: pid, kind: 'shot' }).map((s) => s.data.file).sort();
  assert.deepEqual(shown, [a, a, b].sort());
});

test('export files: an import restores pictures for an admin token too', async () => {
  const p = await planner();
  const { file } = await exported(p);
  const token = (await p.call('POST', '/api/tokens', { name: 'Mover', scope: 'admin' })).json.token as string;
  const res = await (createApp({ store: p.store, auth: new Auth(p.db), trustProxy: true, filesDir: p.filesDir }))
    .request('/api/import', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify(file) });
  const r = await res.json();
  assert.equal(res.status, 200, JSON.stringify(r));
  assert.equal(r.pictures, 1);
  const shot = p.store.list({ project_id: r.projects[0], kind: 'shot' })[0];
  assert.deepEqual(readFileSync(join(p.filesDir, shot.data.file)), PNG);
});

/**
 * An export of one screenshot, changed twice, with two earlier approved versions of the same picture. Screenshots
 * cannot be approved in the app, so the approved versions are added to the export file; the history is real.
 */
async function withEarlierVersions(p: Planner) {
  const pid = p.project('Shop');
  const old = await p.upload(PNG);
  const id = p.shot(pid, 'Checkout', old).id;
  for (const name of ['Checkout page', 'Checkout screen']) assert.equal((await p.call('PATCH', `/api/entities/${id}`, { data: { name } })).status, 200);
  const file = (await p.call('GET', `/api/export?project=${pid}`)).json;
  const shot = file.entities.find((e: any) => e.kind === 'shot');
  shot.approved = { ...shot.data }; shot.approved_at = '2026-03-01T00:00:00.000Z';
  file.revisions = ['Checkout', 'Checkout page'].map((name, i) => ({ id: `r${i}`, entity_id: id, approved_at: `2026-0${i + 1}-01T00:00:00.000Z`, data: { name, file: old } }));
  return { old, file };
}

test("export files: an imported screenshot's earlier versions show its restored picture", async () => {
  const p = await planner();
  const { old, file } = await withEarlierVersions(p);
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const shot = p.store.list({ project_id: r.json.projects[0], kind: 'shot' })[0];
  assert.notEqual(shot.data.file, old);
  const { revisions } = (await p.call('GET', `/api/entities/${shot.id}`)).json;
  assert.deepEqual(revisions.map((v: any) => v.data.file), [shot.data.file, shot.data.file]);
  assert.deepEqual(revisions.map((v: any) => v.data.name), ['Checkout page', 'Checkout']); // only the picture id changed
  assert.equal(shot.approved!.file, shot.data.file);
  const got = await p.call('GET', `/api/files/${shot.data.file}`);
  assert.equal(got.status, 200); assert.deepEqual(got.bytes, PNG);
});

test("export files: the history of a screenshot's earlier versions holds no old picture id", async () => {
  const p = await planner();
  const { old, file } = await withEarlierVersions(p);
  const r = await p.call('POST', '/api/import', file);
  const pid = r.json.projects[0];
  const shot = p.store.list({ project_id: pid, kind: 'shot' })[0];
  const rows = (await p.call('GET', `/api/projects/${pid}/history`)).json.filter((h: any) => h.kind === 'shot');
  const ids = rows.flatMap((h: any) => [h.before?.file, h.after?.file]).filter(Boolean);
  assert.ok(rows.some((h: any) => h.before?.file) && rows.some((h: any) => h.after?.file));
  assert.deepEqual([...new Set(ids)], [shot.data.file]);
  assert.ok(!JSON.stringify(rows).includes(old));
});

test('export files: the history of a deleted screenshot follows a restored picture, and earlier versions keep an unknown id', async () => {
  const p = await planner();
  const { old, file } = await withEarlierVersions(p);
  const shot = file.entities.find((e: any) => e.kind === 'shot');
  file.entities.push({ ...shot, id: 'twin' }); // shows the same picture, so it is still restored
  file.entities.splice(file.entities.indexOf(shot), 1); // the first one is gone, its history remains
  const unknown = '00000000-0000-4000-8000-000000000000';
  file.revisions = [{ ...file.revisions[0], entity_id: 'twin', data: { ...file.revisions[0].data, file: unknown } }];
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const pid = r.json.projects[0];
  const twin = p.store.list({ project_id: pid, kind: 'shot' })[0];
  assert.equal(p.store.revisions(twin.id)[0].data.file, unknown);
  assert.ok(!JSON.stringify(p.store.history(pid)).includes(old));
});

test("export files: a token import still copies no earlier versions and no history", async () => {
  const p = await planner();
  const { file } = await withEarlierVersions(p);
  const token = (await p.call('POST', '/api/tokens', { name: 'Mover', scope: 'admin' })).json.token as string;
  const res = await (createApp({ store: p.store, auth: new Auth(p.db), trustProxy: true, filesDir: p.filesDir }))
    .request('/api/import', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify(file) });
  const r = await res.json();
  assert.equal(res.status, 200, JSON.stringify(r));
  const shot = p.store.list({ project_id: r.projects[0], kind: 'shot' })[0];
  assert.deepEqual(p.store.revisions(shot.id), []);
  assert.deepEqual(p.store.history(r.projects[0]).map((h: any) => h.action), ['imported']);
});

test('export files: an older file without pictures imports exactly as before', async () => {
  const p = await planner();
  const { id, file } = await exported(p);
  delete file.files; // what earlier planners wrote
  const before = { rows: p.fileRows(), disk: p.onDisk() };
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 2); assert.equal(r.json.pictures, 0); assert.equal(r.json.skipped, 0);
  assert.equal(p.store.list({ project_id: r.json.projects[0], kind: 'shot' })[0].data.file, id); // as it always was
  assert.deepEqual({ rows: p.fileRows(), disk: p.onDisk() }, before);
  // The store's own export (no pictures field) still goes through Settings, too.
  assert.equal(await p.settingsImport(JSON.stringify(p.store.export())), `Imported 4 records as 2 new projects. Safety copy kept on the server.`);
});

test('export files: Settings says how many pictures came along', async () => {
  const p = await planner();
  const { file } = await exported(p);
  assert.equal(await p.settingsImport(JSON.stringify(file)), 'Imported 2 records and 1 picture as 1 new project. Safety copy kept on the server.');
  assert.equal(importDone({ imported: 3, pictures: 2, projects: ['x'] }), 'Imported 3 records and 2 pictures as 1 new project. Safety copy kept on the server.');
});

test('export files: a picture no imported screenshot shows is skipped, not saved', async () => {
  const p = await planner();
  const { file } = await exported(p);
  file.files.push({ id: '00000000-0000-4000-8000-000000000000', mime: 'image/gif', name: 'stray.gif', data: GIF.toString('base64') });
  const before = p.onDisk().length;
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200);
  assert.equal(r.json.pictures, 1); assert.equal(r.json.skipped, 1);
  assert.equal(p.onDisk().length, before + 1);
});

test('export files: no path in the file is used as a file name', async () => {
  const p = await planner();
  const { file } = await exported(p);
  const outside = join(p.dataDir, 'escaped.png');
  // An id that is a path is refused, even with a good picture.
  for (const id of ['../escaped.png', '../../../../tmp/escaped.png', '/etc/passwd', 'a/b', 'C:\\escaped.png', '', 'not-an-id']) {
    const bad = structuredClone(file);
    bad.files[0].id = id; bad.entities.find((e: any) => e.kind === 'shot').data.file = id;
    await refusedUnchanged(p, bad, 400, PICTURE_DAMAGED);
  }
  assert.ok(!existsSync(outside));
  // A name with a path in it is a label only: the picture is saved under a new id, the label keeps the last part.
  const named = structuredClone(file);
  named.files[0].name = '../../escaped.png';
  const r = await p.call('POST', '/api/import', named);
  assert.equal(r.status, 200);
  assert.ok(!existsSync(outside));
  assert.ok(p.onDisk().every((f) => /^[0-9a-f-]{36}$/.test(f)), p.onDisk().join());
  const shot = p.store.list({ project_id: r.json.projects[0], kind: 'shot' })[0];
  assert.equal((p.db.prepare('SELECT name FROM files WHERE id = ?').get(shot.data.file) as { name: string }).name, 'escaped.png');
});

test('export files: a damaged picture entry is refused with a plain 400 that changes nothing', async () => {
  const p = await planner();
  const { file } = await exported(p);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = Buffer.from('<html><body>not a picture at all</body></html>');
  const cases: [string, (f: any) => void][] = [
    ['text instead of a picture', (f) => { f.files[0].data = html.toString('base64'); }],
    ['an SVG picture', (f) => { f.files[0].data = svg.toString('base64'); f.files[0].mime = 'image/png'; }],
    ['not base64', (f) => { f.files[0].data = '!!not base64!!'; }],
    ['base64 with junk inside', (f) => { f.files[0].data = f.files[0].data.slice(0, 8) + '\n' + f.files[0].data.slice(8); }],
    ['too short to be a picture', (f) => { f.files[0].data = PNG.subarray(0, 8).toString('base64'); }],
    ['no data', (f) => { delete f.files[0].data; }],
    ['data that is not text', (f) => { f.files[0].data = [1, 2, 3]; }],
    ['an entry that is not an object', (f) => { f.files.push('picture.png'); }],
    ['an entry that is null', (f) => { f.files.push(null); }],
    ['the same picture twice', (f) => { f.files.push({ ...f.files[0] }); }],
  ];
  for (const [what, spoil] of cases) {
    const bad = structuredClone(file);
    spoil(bad);
    await refusedUnchanged(p, bad, 400, PICTURE_DAMAGED).catch((e) => { throw new Error(`${what}: ${e.message}`); });
  }
  for (const files of [{}, 'pictures', 7, null]) await refusedUnchanged(p, { ...file, files }, 400, PICTURES_NOT_A_LIST);
  // Settings shows the words without adding a second step.
  const bad = structuredClone(file); bad.files[0].data = html.toString('base64');
  assert.equal(await p.settingsImport(JSON.stringify(bad)), `Could not import the file. ${PICTURE_DAMAGED}`);
});

test('export files: a picture over 10 MB is refused and changes nothing', async () => {
  const p = await planner();
  const { file } = await exported(p);
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
  file.files[0].data = big.toString('base64');
  await refusedUnchanged(p, file, 400, PICTURE_TOO_LARGE);
});

test('export files: a failure after the pictures are written removes them and keeps the records as they were', async (t: TestContext) => {
  const p = await planner();
  const { file } = await exported(p);
  // A valid file whose import fails late: the pictures and the records are in, then the comment cannot be added.
  file.comments.push({ entity_id: file.entities.find((e: { kind: string }) => e.kind === 'shot').id, project_id: file.entities[0].id, author: 'You', body: 'Looks right', at: file.exported_at });
  p.db.exec("CREATE TRIGGER stop_comments BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT, 'stopped by the test'); END");
  t.mock.method(console, 'error', () => {});
  const comments = () => (p.db.prepare('SELECT COUNT(*) AS n FROM comments').get() as { n: number }).n;
  const before = comments();
  await refusedUnchanged(p, file, 500, 'Something went wrong on the server. If it keeps happening, ask whoever set up the planner to check the server log.', true);
  assert.equal(comments(), before);
});

test('export files: pictures that cannot be saved stop the import and change nothing', async (t: TestContext) => {
  const p = await planner();
  const { file } = await exported(p);
  t.mock.method(console, 'error', () => {});
  const before = p.state();
  const aside = join(p.dataDir, 'files-aside');
  // After the safety copy, an ordinary file takes the pictures folder's place, so no picture can be added (not even by root).
  p.hooks.afterCopy = () => { renameSync(p.filesDir, aside); writeFileSync(p.filesDir, 'not a folder'); };
  const r = await p.call('POST', '/api/import', file);
  rmSync(p.filesDir);
  renameSync(aside, p.filesDir);
  assert.equal(r.status, 500); assert.equal(r.json.error, PICTURES_NOT_SAVED);
  assert.equal(p.state(), before);
});

test('export files: pictures when the planner has never kept any are restored into a new pictures folder', async () => {
  const p = await planner();
  const { file } = await exported(p);
  rmSync(p.filesDir, { recursive: true });
  p.db.exec('DELETE FROM files');
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const shot = p.store.list({ project_id: r.json.projects[0], kind: 'shot' })[0];
  assert.deepEqual(p.onDisk(), [shot.data.file]);
});

test("export files: a file over the import limit gets the planner's plain words and changes nothing", async () => {
  const p = await planner();
  const { file } = await exported(p);
  // Many pictures can make an export larger than one import takes.
  const picture = Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]).toString('base64');
  for (let i = 0; i < 5; i++) file.files.push({ id: `00000000-0000-4000-8000-00000000000${i}`, mime: 'image/png', name: `big-${i}.png`, data: picture });
  const before = p.state(); const copies = p.copies();
  assert.equal(await p.settingsImport(JSON.stringify(file)), 'Could not import the file. This file is over 50 MB, the most your planner can import, so nothing was imported. Ask whoever set up your planner to help you move this data.');
  assert.equal(p.state(), before);
  assert.deepEqual(p.copies(), copies);
});

test('export files: the upload of a picture still accepts real pictures only', async () => {
  const p = await planner();
  for (const bytes of [PNG, JPEG, GIF]) await p.upload(bytes);
  const r = await p.call('POST', '/api/files', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>      '));
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'Only PNG, JPEG, GIF and WEBP pictures are accepted (SVG is not).');
  mkdirSync(p.filesDir, { recursive: true });
  writeFileSync(join(p.filesDir, 'x'), 'y'); // not an id: never served
  assert.equal((await p.call('GET', '/api/files/x')).status, 404);
});
