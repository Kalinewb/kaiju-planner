// A damaged export file is refused in plain words before the safety copy: records sharing an id, a sort or approval
// date the database cannot store, rows missing a required field, and lists that are not lists. Rows the import skips,
// optional fields left out, and lists a token's import ignores never make a file fail.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store, IMPORT_DAMAGED } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { safetyCopy } from '../server/backup.ts';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-damaged-'));
  made.push(dataDir);
  const db = openDb(join(dataDir, 'kaiju.db'));
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(dataDir, 'files'), safetyCopy: () => safetyCopy(db, dataDir, join(dataDir, 'files')) });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const post = async (body: unknown, headers: Record<string, string> = { cookie }) => {
    const raw = JSON.stringify(body);
    const res = await app.request('/api/import', { method: 'POST', headers: { ...from, ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) }, body: raw });
    return { status: res.status, json: await res.json() };
  };
  const copies = () => (existsSync(join(dataDir, 'pre-import-copies')) ? readdirSync(join(dataDir, 'pre-import-copies')).filter((f) => f.endsWith('.db')) : []);
  const count = () => (store.export().entities as unknown[]).length;
  const api = async (method: string, path: string, body: unknown) => {
    const res = await app.request(path, { method, headers: { ...from, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { store, auth, api, post, copies, count, cookie };
}

const AT = '2026-01-01T00:00:00.000Z';
const ent = (id: string, kind: string, project_id: string | null, name: string, more: object = {}) =>
  ({ id, kind, project_id, status: '', title: name, data: { name }, prov: {}, flags: {}, approved: null, created_at: AT, updated_at: AT, ...more });
const base = () => ({
  format: 'kaiju-planner-export', version: 1,
  entities: [ent('p', 'project', null, 'Shop'), ent('a', 'feature', 'p', 'Payment'), ent('b', 'feature', 'p', 'Basket')],
  revisions: [{ entity_id: 'a', approved_at: AT, data: { name: 'Old' } }] as any[],
  links: [{ project_id: 'p', from_id: 'a', to_id: 'b', type: 'depends_on', confirmed: true, source: 'user', note: '', created_at: AT }] as any[],
  comments: [{ project_id: 'p', entity_id: 'a', author: 'You', body: 'Hi', at: AT }] as any[],
  history: [{ project_id: 'p', entity_id: 'a', kind: 'feature', action: 'created', summary: 'Made', actor: 'You', at: AT, before: null, after: null }] as any[],
} as Record<string, any>);
const edit = (f: (file: Record<string, any>) => void) => { const file = base(); f(file); return file; };

const damaged: [string, (f: Record<string, any>) => void][] = [
  ['two records with the same id', (f) => f.entities.push(ent('a', 'feature', 'p', 'Twin'))],
  ['a sort that is an object', (f) => { f.entities[1].sort = { n: 1 }; }],
  ['a sort that is yes/no', (f) => { f.entities[1].sort = true; }],
  ['an approval date that is a list', (f) => { f.entities[1].approved = { name: 'Payment' }; f.entities[1].approved_at = ['x']; }],
  ['a comment without a body', (f) => { delete f.comments[0].body; }],
  ['a comment with an author that is an object', (f) => { f.comments[0].author = {}; }],
  ['a comment without a time', (f) => { f.comments[0].at = null; }],
  ['a relationship without a creation time', (f) => { delete f.links[0].created_at; }],
  ['a relationship without a source', (f) => { delete f.links[0].source; }],
  ['a relationship note that is an object', (f) => { f.links[0].note = { a: 1 }; }],
  ['an earlier version without a date', (f) => { delete f.revisions[0].approved_at; }],
  ['an earlier version without data', (f) => { delete f.revisions[0].data; }],
  ['a history row without an action', (f) => { delete f.history[0].action; }],
  ['a history row whose actor is a list', (f) => { f.history[0].actor = []; }],
  ['a history row without a kind', (f) => { delete f.history[0].kind; }],
  ['a row that is empty (null)', (f) => { f.comments.push(null); }],
  ['revisions that are not a list', (f) => { f.revisions = { a: 1 }; }],
  ['links that are not a list', (f) => { f.links = 'none'; }],
  ['comments that are not a list', (f) => { f.comments = 3; }],
  ['history that is not a list', (f) => { f.history = {}; }],
];

for (const [name, change] of damaged) {
  test(`damaged import: ${name} is refused before the safety copy`, async () => {
    const p = await planner();
    const rows = p.count();
    const r = await p.post(edit(change));
    assert.equal(r.status, 400, JSON.stringify(r.json));
    assert.equal(r.json.error, IMPORT_DAMAGED);
    assert.equal(p.copies().length, 0);
    assert.equal(p.count(), rows);
  });
}

test('damaged import: the same file with nothing damaged imports', async () => {
  const p = await planner();
  const r = await p.post(base());
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 3);
  assert.equal(p.copies().length, 1);
});

test('damaged import: rows the import skips are not checked', async () => {
  const p = await planner();
  const file = edit((f) => {
    f.entities.push(ent('z', 'feature', 'nowhere', 'Orphan', { sort: { x: 1 } }), { kind: 'feature', title: 'No id', sort: [] });
    f.revisions.push({ entity_id: 'nowhere' }, 'text');
    f.links.push({ project_id: 'other', from_id: 'a', to_id: 'b', type: 'depends_on' }, { project_id: 'p', from_id: 'a', to_id: 'b', type: 'made_up' });
    f.comments.push({ project_id: 'p', entity_id: 'gone' }, { project_id: 'other', entity_id: 'a', body: {} });
    f.history.push({ project_id: 'other', action: {} });
  });
  const r = await p.post(file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 3);
});

test('damaged import: optional fields and lists left out still import, as old planners exported them', async () => {
  const p = await planner();
  const file = edit((f) => {
    delete f.revisions; delete f.links; delete f.history;
    f.comments = null;
    delete f.entities[1].sort; f.entities[2].sort = null;
    f.entities[2].approved = { name: 'Basket' }; // approved without a date
  });
  const r = await p.post(file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 3);
  const small = edit((f) => { delete f.links[0].note; delete f.history[0].before; delete f.history[0].after; delete f.history[0].via; delete f.history[0].entity_id; });
  assert.equal((await p.post(small)).status, 200);
});

test('damaged import: a token import ignores damaged revisions and history', async () => {
  const p = await planner();
  const made = await p.api('POST', '/api/tokens', { name: 'bot', scope: 'full' });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const as = { authorization: `Bearer ${made.json.token}` };
  const file = edit((f) => { f.revisions = { broken: true }; f.history = 'broken'; });
  const r = await p.post(file, as);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.imported, 3);
  // the lists it does use are still checked
  assert.equal((await p.post(edit((f) => { f.comments = {}; }), as)).status, 400);
});
