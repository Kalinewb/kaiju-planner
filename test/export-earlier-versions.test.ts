// Moving a planner keeps what earlier versions and the change history show: the pictures only they name travel in the
// export file, and an import points them (and the records and pages they name) at what the new planner made.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { MISSING_PICTURES_HEADER } from '../server/pictures.ts';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 9]);

/** A whole planner with its own data and pictures folder, signed in as the owner. */
async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-earlier-'));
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
  const call = async (method: string, path: string, body?: unknown) => {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const res = await app.request(path, { method, headers: { ...from, cookie, ...(raw ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } : {}) }, body: raw });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, headers: res.headers, json: type.includes('json') ? await res.json() : null, bytes: type.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
  };
  const upload = async (bytes: Buffer) => {
    const res = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': 'screen.png' }, body: new Uint8Array(bytes) });
    assert.equal(res.status, 201);
    return (await res.json()).id as string;
  };
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const edit = async (id: string, data: Record<string, string>) => assert.equal((await call('PATCH', `/api/entities/${id}`, { data })).status, 200);
  /** Export one project through the app, as Settings does. */
  const exportOf = async (pid: string) => {
    const r = await call('GET', `/api/export?project=${pid}`);
    assert.equal(r.status, 200);
    return { file: r.json, missing: r.headers.get(MISSING_PICTURES_HEADER) };
  };
  /** Import a file through the app, as Settings does, and hand back the one new project's id. */
  const importOf = async (file: unknown) => {
    const r = await call('POST', '/api/import', file);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json.projects[0] as string;
  };
  return { dataDir, filesDir, db, store, call, upload, project, edit, exportOf, importOf };
}

/** The bytes the planner serves for a picture id, or the status it answers with. */
async function served(p: Awaited<ReturnType<typeof planner>>, id: string) {
  const r = await p.call('GET', `/api/files/${id}`);
  return r.status === 200 ? r.bytes : r.status;
}

test("a replaced screenshot's earlier picture travels in the export and shows on the new planner", async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const first = await a.upload(PNG);
  const now = await a.upload(JPEG);
  const shot = a.store.create({ kind: 'shot', project_id: pid, data: { name: 'Checkout', file: first } }).id;
  await a.edit(shot, { file: now }); // the picture was replaced: only the history still names the first one
  // An earlier version of the screenshot (as an older planner kept them) names the first picture too.
  a.db.prepare('INSERT INTO revisions (id,entity_id,approved_at,data) VALUES (?,?,?,?)').run('rev-1', shot, '2026-01-01T00:00:00.000Z', JSON.stringify({ name: 'Checkout', file: first }));

  const { file, missing } = await a.exportOf(pid);
  assert.equal(missing, null);
  assert.deepEqual(file.files.map((f: any) => f.id).sort(), [first, now].sort());

  const b = await planner();
  const copy = await b.importOf(file);
  const moved = b.store.list({ project_id: copy, kind: 'shot' })[0];
  assert.deepEqual(await served(b, moved.data.file), JPEG);
  const [earlier] = b.store.revisions(moved.id);
  assert.notEqual(earlier.data.file, first);
  assert.deepEqual(await served(b, earlier.data.file), PNG);
  const edited = b.store.history(copy).find((h: any) => h.kind === 'shot' && h.action === 'edited')!;
  assert.equal(edited.before.file, earlier.data.file);
  assert.equal(edited.after.file, moved.data.file);
  assert.ok(!JSON.stringify(b.store.export(copy)).includes(first), 'no row keeps the old picture id');
});

test("a deleted screenshot's picture travels with its history and shows on the new planner", async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const gone = await a.upload(PNG);
  const shot = a.store.create({ kind: 'shot', project_id: pid, data: { name: 'Old checkout', file: gone } }).id;
  assert.equal((await a.call('DELETE', `/api/entities/${shot}`)).status, 200);

  const { file, missing } = await a.exportOf(pid);
  assert.equal(missing, null);
  assert.deepEqual(file.files.map((f: any) => f.id), [gone]);

  const b = await planner();
  const copy = await b.importOf(file);
  const rows = b.store.history(copy).filter((h: any) => h.kind === 'shot');
  const ids = [...new Set(rows.flatMap((h: any) => [h.before?.file, h.after?.file]).filter(Boolean))];
  assert.equal(ids.length, 1);
  assert.notEqual(ids[0], gone);
  assert.deepEqual(await served(b, ids[0]), PNG);
});

test('a picture only the history names that is gone from disk is left out, and not counted as missing', async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const gone = await a.upload(PNG);
  const now = await a.upload(JPEG);
  const shot = a.store.create({ kind: 'shot', project_id: pid, data: { name: 'Checkout', file: gone } }).id;
  await a.edit(shot, { file: now });
  rmSync(join(a.filesDir, gone));
  const { file, missing } = await a.exportOf(pid);
  assert.equal(missing, null); // the screenshot itself shows its picture
  assert.deepEqual(file.files.map((f: any) => f.id), [now]);
});

test("a token's import restores no picture that only earlier versions or history name", async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const first = await a.upload(PNG);
  const shot = a.store.create({ kind: 'shot', project_id: pid, data: { name: 'Checkout', file: first } }).id;
  await a.edit(shot, { file: await a.upload(JPEG) });
  const { file } = await a.exportOf(pid);

  const b = await planner();
  const token = (await b.call('POST', '/api/tokens', { name: 'Mover', scope: 'admin' })).json.token as string;
  const res = await createApp({ store: b.store, auth: new Auth(b.db), trustProxy: true, filesDir: b.filesDir })
    .request('/api/import', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify(file) });
  const r = await res.json();
  assert.equal(res.status, 200, JSON.stringify(r));
  assert.equal(r.pictures, 1); // the one the screenshot shows
  assert.equal(r.skipped, 1); // the earlier one: its history is not copied
});

test("an imported feature's earlier version and history name the new components, not the old ones", async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const cart = a.store.create({ kind: 'part', project_id: pid, data: { name: 'Cart' } }).id;
  const pay = a.store.create({ kind: 'part', project_id: pid, data: { name: 'Payments' } }).id;
  const feature = a.store.create({ kind: 'feature', project_id: pid, data: { name: 'Pay later', part_id: cart } }).id;
  assert.equal((await a.call('POST', `/api/entities/${feature}/approve`)).status, 200);
  await a.edit(feature, { part_id: pay });
  assert.equal((await a.call('POST', `/api/entities/${feature}/approve`)).status, 200); // the first approval is now an earlier version

  const { file } = await a.exportOf(pid);
  // An earlier version that names a component the file does not have points at no component, as the record would.
  file.revisions.push({ id: 'r-x', entity_id: feature, approved_at: '2025-01-01T00:00:00.000Z', data: { name: 'Pay later', part_id: 'not-in-the-file' } });
  const b = await planner();
  const copy = await b.importOf(file);
  const parts = b.store.list({ project_id: copy, kind: 'part' });
  const newCart = parts.find((x) => x.title === 'Cart')!.id;
  const newPay = parts.find((x) => x.title === 'Payments')!.id;
  const moved = b.store.list({ project_id: copy, kind: 'feature' })[0];
  assert.equal(moved.data.part_id, newPay);

  const revs = b.store.revisions(moved.id);
  assert.deepEqual(revs.map((r: any) => r.data.part_id), [newCart, '']);
  const edited = b.store.history(copy).find((h: any) => h.kind === 'feature' && h.action === 'edited')!;
  assert.equal(edited.before.part_id, newCart);
  assert.equal(edited.after.part_id, newPay);
  const created = b.store.history(copy).find((h: any) => h.kind === 'feature' && h.action === 'created')!;
  assert.equal(created.after.part_id, newCart);
  const rows = JSON.stringify([revs, b.store.history(copy)]);
  for (const old of [cart, pay, feature]) assert.ok(!rows.includes(old), `no earlier version or history row names ${old}`);
});

test("an imported page's earlier version and history open the new page", async () => {
  const a = await planner();
  const pid = a.project('Shop');
  const part = a.store.create({ kind: 'part', project_id: pid, data: { name: 'Shop' } }).id;
  const page = (name: string, elements = '[]') => a.store.create({ kind: 'page', project_id: pid, data: { name, part_id: part, elements } }).id;
  const help = page('Help');
  const basket = page('Basket');
  const opens = (id: string) => JSON.stringify([{ id: 'b1', type: 'button', props: { label: 'Go', opens: id } }]);
  const home = page('Home', opens(help));
  await a.edit(home, { name: 'Start', elements: opens(basket) }); // the button used to open Help

  const { file } = await a.exportOf(pid);
  // Pages are not approved in the app, so an earlier version is added to the file as an older planner kept it.
  file.revisions.push({ id: 'r-p', entity_id: home, approved_at: '2026-01-01T00:00:00.000Z', data: { name: 'Home', part_id: part, elements: opens(help) } });
  const b = await planner();
  const copy = await b.importOf(file);
  const pages = b.store.list({ project_id: copy, kind: 'page' });
  const id = (name: string) => pages.find((x) => x.title === name)!.id;
  const button = (d: any) => JSON.parse(d.elements)[0].props.opens;
  const moved = pages.find((x) => x.title === 'Start')!;
  assert.equal(button(moved.data), id('Basket'));

  const [earlier] = b.store.revisions(moved.id);
  assert.equal(button(earlier.data), id('Help'));
  assert.equal(earlier.data.part_id, b.store.list({ project_id: copy, kind: 'part' })[0].id);
  const edited = b.store.history(copy).find((h: any) => h.kind === 'page' && h.action === 'edited' && h.entity_id === moved.id)!;
  assert.equal(button(edited.before), id('Help'));
  assert.equal(button(edited.after), id('Basket'));
  const created = b.store.history(copy).find((h: any) => h.kind === 'page' && h.action === 'created' && h.entity_id === moved.id)!;
  assert.equal(button(created.after), id('Help'));
  const rows = JSON.stringify([b.store.revisions(moved.id), b.store.history(copy)]);
  for (const old of [help, basket, home, part]) assert.ok(!rows.includes(old), `no earlier version or history row names ${old}`);
});
