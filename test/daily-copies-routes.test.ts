// GET /api/daily-copies, the run that switching the setting on starts, and bringing a project back from a copy as a new
// project. The copies hold logins, so only the owner's signed-in session may ask about them.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy } from '../server/backup.ts';
import { dailyCopies } from '../server/daily-copies.ts';
import { copyDay } from '../shared/copy-day.ts';
import { FIXTURES } from './schema-fixtures.ts';

const REFUSAL = 'Only you, signed in to the app, can see or use safety copies.';

async function setup(t: TestContext, { available = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-daily-'));
  const db = openDb(join(dataDir, 'kaiju.db'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const copies = dailyCopies({ db, dataDir });
  const filesDir = join(dataDir, 'files');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir, safetyCopy: () => safetyCopy(db, dataDir, filesDir), ...(available ? { dailyCopies: copies } : {}) });
  const req = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: await res.json() as any };
  };
  const { cookie } = await req('POST', '/api/auth/login', { password: 'correct horse battery' });
  const owner = (method: string, path: string, body?: unknown) => req(method, path, body, { cookie });
  /** The run that switching on starts is not awaited by the reply; two turns of the loop see it done. */
  const settle = async () => { for (let i = 0; i < 2; i++) await new Promise<void>((done) => setImmediate(done)); };
  return { req, owner, copies, settle, store, db, dataDir, filesDir };
}

test('daily copies route: needs a login', async (t) => {
  const { req } = await setup(t);
  assert.equal((await req('GET', '/api/daily-copies')).status, 401);
});

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  test(`daily copies route: a ${scope} token is refused`, async (t) => {
    const { req, owner } = await setup(t);
    const { token } = (await owner('POST', '/api/tokens', { name: scope, scope })).json;
    const r = await req('GET', '/api/daily-copies', undefined, { authorization: `Bearer ${token}` });
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { error: REFUSAL });
  });
}

test('daily copies route: off, then switching on makes the first copy straight away', async (t) => {
  const { owner, settle } = await setup(t);
  assert.deepEqual((await owner('GET', '/api/daily-copies')).json, { on: false, available: true, copies: [], last_error: null });
  assert.equal((await owner('POST', '/api/experimental', { daily_copies: true })).json.daily_copies, true);
  await settle();
  const r = (await owner('GET', '/api/daily-copies')).json;
  assert.equal(r.on, true);
  assert.equal(r.copies.length, 1);
  assert.deepEqual(Object.keys(r.copies[0]).sort(), ['bytes', 'day', 'made', 'name']);
});

test('daily copies route: switching off keeps the copies already made', async (t) => {
  const { owner, settle, copies } = await setup(t);
  await owner('POST', '/api/experimental', { daily_copies: true });
  await settle();
  await owner('POST', '/api/experimental', { daily_copies: false });
  const r = (await owner('GET', '/api/daily-copies')).json;
  assert.equal(r.on, false);
  assert.equal(copies.list().length, 1);
});

test('daily copies route: a planner started without them says so, and the switch still saves', async (t) => {
  const { owner } = await setup(t, { available: false });
  assert.equal((await owner('POST', '/api/experimental', { daily_copies: true })).status, 200);
  assert.deepEqual((await owner('GET', '/api/daily-copies')).json, { on: true, available: false, copies: [], last_error: null });
});

// ---------- bringing a project back ----------

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const GONE = 'This safety copy is no longer there. Reload the page to see the copies you have.';
const NOT_IN_COPY = 'This project is not in that safety copy. Reload the page to see the projects you can bring back.';
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
/** What a project holds, without the time of the export itself. */
const recordsOf = (store: Store, project_id: string) => { const { exported_at: _, ...rest } = store.export(project_id); return rest; };

/** A planner with the switch on and today's copy made. */
async function withCopy(t: TestContext) {
  const s = await setup(t);
  await s.owner('POST', '/api/experimental', { daily_copies: true });
  await s.settle();
  return s;
}
const copyName = (s: { copies: { list(): { name: string }[] } }) => s.copies.list()[0].name;
const readingFiles = (dir: string) => readdirSync(dir).filter((n) => n.startsWith('.reading'));

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  test(`daily copies restore: a ${scope} token can neither list a copy's projects nor bring one back`, async (t) => {
    const s = await withCopy(t);
    const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
    const { token } = (await s.owner('POST', '/api/tokens', { name: scope, scope })).json;
    const auth = { authorization: `Bearer ${token}` };
    const list = await s.req('GET', `/api/daily-copies/${copyName(s)}/projects`, undefined, auth);
    assert.equal(list.status, 403);
    assert.deepEqual(list.json, { error: REFUSAL });
    const back = await s.req('POST', `/api/daily-copies/${copyName(s)}/restore`, { project_id: p.id }, auth);
    assert.equal(back.status, 403);
    // drafts and manager tokens are already refused by their power level; admin and full by the route itself.
    if (scope === 'admin' || scope === 'full') assert.deepEqual(back.json, { error: REFUSAL });
    assert.equal(s.store.list({ kind: 'project' }).length, 1);
    assert.deepEqual(readingFiles(s.copies.dir), []);
  });
}

test('daily copies restore: a planner started without them answers 503 on both routes', async (t) => {
  const { owner } = await setup(t, { available: false });
  await owner('POST', '/api/experimental', { daily_copies: true });
  for (const r of [await owner('GET', '/api/daily-copies/kaiju-2026-12-01.db/projects'), await owner('POST', '/api/daily-copies/kaiju-2026-12-01.db/restore', { project_id: 'x' })]) {
    assert.equal(r.status, 503);
    assert.match(r.json.error, /^This planner was started without a place for safety copies, so nothing was brought back\./);
  }
});

test('daily copies restore: with the switch off, both routes say to turn it on and nothing is brought back', async (t) => {
  const s = await withCopy(t);
  const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
  await s.owner('POST', '/api/experimental', { daily_copies: false });
  const back = await s.owner('POST', `/api/daily-copies/${copyName(s)}/restore`, { project_id: p.id });
  assert.equal(back.status, 409);
  assert.deepEqual(back.json, { error: 'Turn on Daily safety copies first.' });
  assert.equal((await s.owner('GET', `/api/daily-copies/${copyName(s)}/projects`)).status, 409);
  assert.equal(s.store.list({ kind: 'project' }).length, 1);
});

test('daily copies restore: a name that is not one of the copies is not found, and nothing is read', async (t) => {
  const s = await withCopy(t);
  const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
  // Named like a copy, but a link to the planner's own database.
  symlinkSync(join(s.dataDir, 'kaiju.db'), join(s.copies.dir, 'kaiju-2020-01-01.db'));
  writeFileSync(join(s.copies.dir, 'x.db'), 'not a copy');
  const before = readdirSync(s.copies.dir).sort();
  for (const name of ['..%2Fkaiju.db', '%2E%2E%2Fkaiju.db', 'x.db', 'kaiju-2020-01-01.db', `${copyName(s)}.incomplete`, encodeURIComponent(join(s.copies.dir, copyName(s)))]) {
    const list = await s.owner('GET', `/api/daily-copies/${name}/projects`);
    assert.equal(list.status, 404, name);
    assert.deepEqual(list.json, { error: GONE });
    const back = await s.owner('POST', `/api/daily-copies/${name}/restore`, { project_id: p.id });
    assert.equal(back.status, 404, name);
    assert.deepEqual(back.json, { error: GONE });
  }
  // A path with a real slash is no route at all.
  assert.equal((await s.owner('GET', '/api/daily-copies/../kaiju.db/projects')).status, 404);
  assert.deepEqual(readdirSync(s.copies.dir).sort(), before);
  assert.equal(s.store.list({ kind: 'project' }).length, 1);
  assert.equal(existsSync(join(s.dataDir, 'pre-import-copies')), false);
});

test('daily copies restore: a project that is not in the copy is not found, and the reading file is gone', async (t) => {
  const s = await withCopy(t);
  const later = s.store.create({ kind: 'project', data: { name: 'Made after the copy' } });
  for (const project_id of ['no-such-project', later.id, 42, undefined]) {
    const r = await s.owner('POST', `/api/daily-copies/${copyName(s)}/restore`, { project_id });
    assert.equal(r.status, 404, String(project_id));
    assert.deepEqual(r.json, { error: NOT_IN_COPY });
  }
  assert.deepEqual(readingFiles(s.copies.dir), []);
  assert.equal(s.store.list({ kind: 'project' }).length, 1);
  assert.equal(existsSync(join(s.dataDir, 'pre-import-copies')), false);
});

test('daily copies restore: the projects in a copy, with their feature counts', async (t) => {
  const s = await setup(t);
  const a = s.store.create({ kind: 'project', data: { name: 'My app' } });
  s.store.create({ kind: 'feature', project_id: a.id, data: { name: 'Log in' } });
  s.store.create({ kind: 'feature', project_id: a.id, data: { name: 'Search' } });
  const b = s.store.create({ kind: 'project', data: { name: 'Garden' } });
  await s.owner('POST', '/api/experimental', { daily_copies: true });
  await s.settle();
  s.store.create({ kind: 'feature', project_id: b.id, data: { name: 'Added after the copy' } });
  s.store.update(a.id, { data: { name: 'My app, renamed since' } });
  s.store.purgeTrash(s.store.remove(b.id, true));
  const r = await s.owner('GET', `/api/daily-copies/${copyName(s)}/projects`);
  assert.equal(r.status, 200);
  // "now" is the name the project has today, or null when it is gone.
  assert.deepEqual([...r.json].sort((x, y) => x.title.localeCompare(y.title)), [{ id: b.id, title: 'Garden', features: 0, now: null }, { id: a.id, title: 'My app', features: 2, now: 'My app, renamed since' }]);
  assert.deepEqual(readingFiles(s.copies.dir), []);
});

test('daily copies restore: a project deleted for good comes back beside the others as it was, and nothing else changes', async (t) => {
  const s = await setup(t);
  const { store } = s;
  const p = store.create({ kind: 'project', data: { name: 'My app' } });
  const f1 = store.create({ kind: 'feature', project_id: p.id, data: { name: 'Log in' } });
  const f2 = store.create({ kind: 'feature', project_id: p.id, data: { name: 'Search' } });
  store.create({ kind: 'task', project_id: p.id, data: { name: 'Make the form', feature_id: f1.id } });
  store.addComment(f1.id, 'Keep it short.');
  store.addLink({ project_id: p.id, from_id: f2.id, to_id: f1.id, type: 'depends_on', confirmed: true });
  store.approve(p.id);
  const other = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.create({ kind: 'feature', project_id: other.id, data: { name: 'Water plan' } });
  await s.owner('POST', '/api/experimental', { daily_copies: true });
  await s.settle();
  const name = copyName(s);
  const copyFile = join(s.copies.dir, name);
  const copyHash = hash(copyFile);

  // Deleted for good after the copy was made, and the other project changed since.
  store.purgeTrash(store.remove(p.id, true));
  store.create({ kind: 'feature', project_id: other.id, data: { name: 'Added since' } });
  const before = recordsOf(store, other.id);

  const r = await s.owner('POST', `/api/daily-copies/${name}/restore`, { project_id: p.id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const suffix = ` (as on ${copyDay(s.copies.list()[0].day)})`;
  const back = store.get(r.json.project_id);
  assert.notEqual(back.id, p.id);
  assert.deepEqual(r.json.projects, [back.id]);
  assert.equal(back.data.name, `My app${suffix}`);
  assert.equal(back.title, `My app${suffix}`);
  assert.equal(back.approved?.name, `My app${suffix}`);
  assert.deepEqual(store.list({ project_id: back.id, kind: 'feature' }).map((e) => e.title).sort(), ['Log in', 'Search']);
  const [task] = store.list({ project_id: back.id, kind: 'task' });
  const login = store.list({ project_id: back.id, kind: 'feature' }).find((e) => e.title === 'Log in')!;
  assert.equal(task.data.feature_id, login.id);
  assert.deepEqual(store.comments(login.id).map((c) => c.body), ['Keep it short.']);
  assert.deepEqual(store.links(back.id).map((l) => [l.type, l.to_id, l.confirmed]), [['depends_on', login.id, true]]);
  assert.equal(r.json.without_picture, 0);

  // Nothing that was there is changed, and the copy is as it was.
  assert.deepEqual(recordsOf(store, other.id), before);
  assert.deepEqual(store.list({ kind: 'project' }).map((e) => e.id).sort(), [other.id, back.id].sort());
  assert.equal(hash(copyFile), copyHash);
  // The pre-import safety copy, made first as for every import.
  assert.ok(r.json.safetyCopy && existsSync(r.json.safetyCopy));
  assert.deepEqual(readingFiles(s.copies.dir), []);
});

test('daily copies restore: a copy that cannot be read brings nothing back and leaves no reading file', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await withCopy(t);
  writeFileSync(join(s.copies.dir, 'kaiju-2020-01-01.db'), 'this is not a database, it was damaged');
  const r = await s.owner('POST', '/api/daily-copies/kaiju-2020-01-01.db/restore', { project_id: 'p1' });
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: 'This safety copy could not be read, so nothing was brought back. Try the copy from another day.' });
  assert.equal((await s.owner('GET', '/api/daily-copies/kaiju-2020-01-01.db/projects')).status, 500);
  assert.deepEqual(readingFiles(s.copies.dir), []);
  assert.equal(readFileSync(join(s.copies.dir, 'kaiju-2020-01-01.db'), 'utf8'), 'this is not a database, it was damaged');
  assert.equal(s.store.list({ kind: 'project' }).length, 0);
});

test('daily copies restore: a copy from the oldest schema comes back, and the copy itself is not brought up to date', async (t) => {
  const s = await withCopy(t);
  const oldest = FIXTURES[0];
  const file = join(s.copies.dir, 'kaiju-2026-01-02.db');
  const old = new DatabaseSync(file);
  for (const sql of oldest.sql) old.exec(sql);
  old.close();
  const copyHash = hash(file);
  const listed = await s.owner('GET', '/api/daily-copies/kaiju-2026-01-02.db/projects');
  assert.deepEqual(listed.json, [{ id: 'p1', title: 'Recipe box', features: 2, now: null }]);
  const r = await s.owner('POST', '/api/daily-copies/kaiju-2026-01-02.db/restore', { project_id: 'p1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const back = s.store.get(r.json.project_id);
  assert.equal(back.data.name, 'Recipe box (as on 2 Jan)');
  assert.equal(back.data.description, 'Keep family recipes — æøå 🍲');
  assert.deepEqual(s.store.list({ project_id: back.id, kind: 'feature' }).map((e) => e.title).sort(), ['Search recipes', 'Share a recipe']);
  assert.equal(hash(file), copyHash);
  assert.deepEqual(readingFiles(s.copies.dir), []);
});

test('daily copies restore: a screenshot keeps its picture while this planner still has it, and is counted when not', async (t) => {
  const s = await setup(t);
  const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
  const files: string[] = [];
  for (const shot of ['Kept', 'Lost']) {
    const id = randomUUID();
    mkdirSync(s.filesDir, { recursive: true });
    writeFileSync(join(s.filesDir, id), PNG);
    s.db.prepare('INSERT INTO files (id,mime,size,name,created_at) VALUES (?,?,?,?,?)').run(id, 'image/png', PNG.length, `${shot}.png`, new Date().toISOString());
    s.store.create({ kind: 'shot', project_id: p.id, data: { name: shot, file: id } });
    files.push(id);
  }
  await s.owner('POST', '/api/experimental', { daily_copies: true });
  await s.settle();
  rmSync(join(s.filesDir, files[1]));
  const r = await s.owner('POST', `/api/daily-copies/${copyName(s)}/restore`, { project_id: p.id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.without_picture, 1);
  assert.equal(r.json.pictures, 1);
  const shots = s.store.list({ project_id: r.json.project_id, kind: 'shot' });
  const kept = shots.find((e) => e.title === 'Kept')!;
  assert.notEqual(kept.data.file, files[0]);
  assert.deepEqual(readFileSync(join(s.filesDir, kept.data.file as string)), Buffer.from(PNG));
  assert.equal(shots.length, 2);
});

test('daily copies restore: a normal import is still named "(imported YYYY-MM-DD)"', async (t) => {
  const s = await setup(t);
  const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
  const r = await s.owner('POST', '/api/import', s.store.export(p.id));
  assert.equal(r.status, 200);
  assert.equal(s.store.get(r.json.projects[0]).data.name, `My app (imported ${new Date().toISOString().slice(0, 10)})`);
  assert.equal(r.json.project_id, undefined);
});

test('daily copies restore: the day in a copy\'s name is said as day and short month', () => {
  assert.equal(copyDay('2026-12-09'), '9 Dec');
  assert.equal(copyDay('2027-01-31'), '31 Jan');
});

test('daily copies restore: a pictures folder that cannot be read says so, and brings nothing back', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await setup(t);
  const p = s.store.create({ kind: 'project', data: { name: 'My app' } });
  const id = randomUUID();
  s.db.prepare('INSERT INTO files (id,mime,size,name,created_at) VALUES (?,?,?,?,?)').run(id, 'image/png', PNG.length, 'a.png', new Date().toISOString());
  s.store.create({ kind: 'shot', project_id: p.id, data: { name: 'Shot', file: id } });
  await s.owner('POST', '/api/experimental', { daily_copies: true });
  await s.settle();
  // Where the picture should be is a folder, so reading it fails with something other than "not there".
  mkdirSync(join(s.filesDir, id), { recursive: true });
  const r = await s.owner('POST', `/api/daily-copies/${copyName(s)}/restore`, { project_id: p.id });
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: 'Your planner could not read its pictures, so nothing was brought back. Ask whoever set up your planner to check the "files" folder on the server, then try again.' });
  assert.equal(s.store.list({ kind: 'project' }).length, 1);
  assert.deepEqual(readingFiles(s.copies.dir), []);
});
