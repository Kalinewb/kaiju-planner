// An import file is checked before the safety copy is made: a wrong or damaged file gets a plain 400, leaves no
// copy on disk and adds nothing. A valid file imports as before, with exactly one copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store, HttpError, IMPORT_DAMAGED, IMPORT_NEWER_KIND, IMPORT_NOT_AN_EXPORT } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { ApiError } from '../web/src/api.ts';
import { importFailed } from '../web/src/import-message.ts';

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  let copies = 0;
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), safetyCopy: () => `copy-${++copies}` });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const login = () => call('POST', '/api/auth/login', { password: 'correct horse battery' });
  const projects = () => store.list({ kind: 'project' }).length;
  const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM entities').get() as { n: number }).n;
  return { store, db, call, login, projects, rows, copies: () => copies };
}

/** An export of one project with a feature in it. */
function exportFile(store: Store) {
  const p = store.create({ kind: 'project', data: { name: 'Shop' } });
  store.create({ kind: 'feature', project_id: p.id, data: { name: 'Checkout' } });
  return store.export(p.id) as any;
}

/** Sends the file and expects a 400 with these words, no safety copy and nothing added. */
async function refused(s: ReturnType<typeof setup>, file: unknown, error: string) {
  const before = { copies: s.copies(), projects: s.projects(), rows: s.rows() };
  const r = await s.call('POST', '/api/import', file);
  assert.equal(r.status, 400, JSON.stringify(r.json));
  assert.equal(r.json.error, error);
  assert.deepEqual({ copies: s.copies(), projects: s.projects(), rows: s.rows() }, before);
}

test('import checks: a file that is not an export gets a 400 and no safety copy', async () => {
  const s = setup();
  await s.login();
  for (const file of [{ nonsense: true }, [1, 2], null, 'text', { format: 'kaiju-planner-export', version: 2, entities: [] }, { format: 'kaiju-planner-export', version: 1, entities: {} }])
    await refused(s, file, IMPORT_NOT_AN_EXPORT);
  // Not an export even with a pictures list: the file itself is refused first.
  await refused(s, { files: 'pictures' }, IMPORT_NOT_AN_EXPORT);
  assert.equal(s.copies(), 0);
});

test('import checks: a project without created_at is damaged: 400, no safety copy, no project added', async () => {
  const s = setup();
  await s.login();
  const file = exportFile(s.store);
  delete file.entities.find((e: any) => e.kind === 'project').created_at;
  await refused(s, file, IMPORT_DAMAGED);
  assert.equal(s.projects(), 1);
  assert.equal(s.copies(), 0);
});

test('import checks: other damaged rows get the same plain words', async () => {
  const s = setup();
  await s.login();
  const file = exportFile(s.store);
  const spoilers: [string, (f: any) => void][] = [
    ['a record whose title is not text', (f) => { f.entities.find((e: any) => e.kind === 'feature').title = 42; }],
    ['a record without a title', (f) => { delete f.entities.find((e: any) => e.kind === 'feature').title; }],
    ['a record without updated_at', (f) => { delete f.entities.find((e: any) => e.kind === 'feature').updated_at; }],
    ['an empty created_at', (f) => { f.entities.find((e: any) => e.kind === 'feature').created_at = ''; }],
    ['a created_at that is not text', (f) => { f.entities[0].created_at = 20261201; }],
    ['a status that is not text', (f) => { f.entities.find((e: any) => e.kind === 'feature').status = null; }],
  ];
  for (const [what, spoil] of spoilers) {
    const bad = structuredClone(file);
    spoil(bad);
    await refused(s, bad, IMPORT_DAMAGED).catch((e) => { throw new Error(`${what}: ${e.message}`); });
  }
  // With an access token too, and with Store.import called directly.
  const token = new ApiTokens(s.db).create('Claude Code', 'full').token;
  const bad = structuredClone(file); delete bad.entities[0].created_at;
  const before = s.rows();
  const r = await s.call('POST', '/api/import', bad, { authorization: `Bearer ${token}` });
  assert.equal(r.status, 400); assert.equal(r.json.error, IMPORT_DAMAGED);
  assert.throws(() => s.store.import(bad), (e) => e instanceof HttpError && e.status === 400 && e.message === IMPORT_DAMAGED);
  assert.equal(s.rows(), before);
  assert.equal(s.copies(), 0);
});

test('import checks: an unknown kind gets a 400 that says to update this planner, and no safety copy', async () => {
  const s = setup();
  await s.login();
  const file = exportFile(s.store);
  file.entities.push({ ...file.entities[1], id: 'later', kind: 'milestone' });
  await refused(s, file, IMPORT_NEWER_KIND);
  assert.match(IMPORT_NEWER_KIND, /newer Kaiju Planner/);
  assert.match(IMPORT_NEWER_KIND, /Update this planner/);
  assert.equal(s.copies(), 0);
});

test('import checks: a valid export still imports with one safety copy', async () => {
  const s = setup();
  await s.login();
  const file = exportFile(s.store);
  const r = await s.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 2);
  assert.equal(r.json.safetyCopy, 'copy-1');
  assert.equal(s.copies(), 1);
  assert.equal(s.projects(), 2);
});

test('import checks: rows the import skips anyway are not checked', async () => {
  const s = setup();
  await s.login();
  const file = exportFile(s.store);
  // A record of an unknown kind and no dates that belongs to no project in the file, and a row without a text id.
  file.entities.push({ id: 'stray', kind: 'milestone', project_id: 'somewhere-else' }, { id: 7, kind: 'feature' }, null);
  const r = await s.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.skipped, 3);
  assert.equal(s.copies(), 1);
});

test('import checks: Settings shows the damaged-file words without a second step', () => {
  assert.equal(importFailed(new ApiError(400, { error: IMPORT_DAMAGED })), `Could not import the file. ${IMPORT_DAMAGED}`);
  assert.equal(importFailed(new ApiError(400, { error: IMPORT_NEWER_KIND })), `Could not import the file. ${IMPORT_NEWER_KIND}`);
});
