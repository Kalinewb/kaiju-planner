// K-163: the server's remaining terse errors say what happened and what to do next, with the same status codes and extra fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { bulkImport } from '../server/bulk.ts';
import { KINDS } from '../shared/schema.ts';

const PW = 'correct horse battery';
const dirs: string[] = [];

async function setup(withFiles = true) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-words-')); dirs.push(dir);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: withFiles ? join(dir, 'files') : undefined });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null, cookie: r.headers.get('set-cookie') };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { db, store, call, owner, pid, app };
}

async function refused(r: Promise<{ status: number; json: any }>, status: number, error: string | RegExp, extra: Record<string, unknown> = {}) {
  const got = await r;
  assert.equal(got.status, status, JSON.stringify(got.json));
  if (typeof error === 'string') assert.equal(got.json.error, error); else assert.match(got.json.error, error);
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(got.json[k], v, k);
  return got.json;
}

test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('creating without a project, or in one that is not there, says what to send', async () => {
  const { owner, store } = await setup();
  const before = store.list({}).length;
  await refused(owner('POST', '/api/entities', { kind: 'task', data: { name: 'x' } }), 400,
    'Nothing was created: it has no project. Send "project_id", the id of the project it belongs to (kaiju_list_projects shows the ids).');
  await refused(owner('POST', '/api/entities', { kind: 'task', project_id: 'nope', data: { name: 'x' } }), 400,
    'Nothing was created: that project was not found. It may have been deleted. Check "project_id" and try again.');
  assert.equal(store.list({}).length, before);
});

test('an unknown record, relationship or comment is a 404 that says so, with code not_found', async () => {
  const { owner } = await setup();
  const record = 'That record was not found. It may have been deleted. Check the id and try again.';
  await refused(owner('GET', '/api/entities/nope'), 404, record, { code: 'not_found' });
  await refused(owner('GET', '/api/entities/nope/comments'), 404, record, { code: 'not_found' });
  const link = 'That relationship was not found. It may have been deleted. Read the project\'s relationships again to find it.';
  await refused(owner('POST', '/api/links/nope/confirm'), 404, link, { code: 'not_found' });
  await refused(owner('DELETE', '/api/links/nope'), 404, link, { code: 'not_found' });
  await refused(owner('DELETE', '/api/comments/nope'), 404,
    'That comment was not found. It may have been removed. Read the comments again to find it.', { code: 'not_found' });
});

test('an unknown address under /api/ says it is not part of the planner', async () => {
  const { owner } = await setup();
  const j = await refused(owner('GET', '/api/nothing-here'), 404, 'This address is not part of the planner. If Claude Code or another program sent it, update that program or check the address it uses.');
  assert.deepEqual(Object.keys(j), ['error']);
});

test('a picture that is not there, or a place for pictures that is missing, says what to do', async () => {
  const gone = 'That picture was not found. It may have been deleted, or it was not kept when this planner was restored. Add the picture again.';
  const { owner } = await setup();
  await refused(owner('GET', '/api/files/00000000-0000-0000-0000-000000000000'), 404, gone, { code: 'not_found' });
  const none = await setup(false);
  await refused(none.owner('POST', '/api/files', {}), 503,
    'This planner has no place to keep pictures, so the picture was not added. Ask whoever set up your planner to check its "files" folder, then try again.');
});

test('a field that is not text, a picture that was never uploaded and a bad status say how to fix it', async () => {
  const { owner, pid, store } = await setup();
  await refused(owner('POST', '/api/entities', { kind: 'task', project_id: pid, data: { name: 5 } }), 400,
    '"Task name" must be written as text. Nothing was saved. Send it again as text, or leave it out.');
  await refused(owner('POST', '/api/entities', { kind: 'shot', project_id: pid, data: { name: 'S', file: 'nope' } }), 400,
    'That picture was not uploaded, so nothing was saved. Add the picture again, then save.');
  const list = KINDS.issue.statuses!.join(', ');
  await refused(owner('POST', '/api/entities', { kind: 'issue', project_id: pid, status: 'Nope', data: { name: 'I' } }), 400,
    `"Nope" is not a status for an issue. Use one of: ${list}. Nothing was changed.`);
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } }).id;
  await refused(owner('POST', `/api/entities/${task}/status`, { status: 'Nope' }), 400,
    new RegExp(`^"Nope" is not a status for a task\\. Use one of: .*\\. Nothing was changed\\.$`));
  assert.equal(store.get(task).status, 'Backlog');
});

test('Completed without a confirmation keeps needsConfirmation and says how to confirm', async () => {
  const { owner, pid, store } = await setup();
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } }).id;
  await refused(owner('POST', `/api/entities/${task}/status`, { status: 'Completed' }), 409,
    'Marking something as Completed needs your confirmation, so nothing was changed. In the app, confirm when it asks. From Claude Code, send "confirmed": true, or a "note" that says what you saw.',
    { needsConfirmation: true });
  assert.notEqual(store.get(task).status, 'Completed');
});

test('deleting a record that others point to keeps the list of references and says what to do', async () => {
  const { owner, pid, store } = await setup();
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Panel' } }).id;
  store.create({ kind: 'feature', project_id: pid, data: { name: 'F', part_id: part } });
  const j = await refused(owner('DELETE', `/api/entities/${part}`), 409,
    'Other records point to this one, so it was not deleted. Look at the records listed, change or remove what points here, then delete it again.');
  assert.equal(j.references.length, 1);
  assert.equal(store.get(part).id, part);
});

test('a relationship between records of two projects, with itself, or twice says what to change', async () => {
  const { owner, pid, store } = await setup();
  const other = store.create({ kind: 'project', data: { name: 'Q' } }).id;
  const a = store.create({ kind: 'feature', project_id: pid, data: { name: 'A' } }).id;
  const b = store.create({ kind: 'feature', project_id: pid, data: { name: 'B' } }).id;
  const c = store.create({ kind: 'feature', project_id: other, data: { name: 'C' } }).id;
  const link = (from_id: string, to_id: string) => owner('POST', '/api/links', { project_id: pid, from_id, to_id, type: 'depends_on' });
  await refused(link(a, c), 400, 'Both records must be in the same project, so nothing was saved. Choose two records from this project.');
  await refused(link(a, a), 400, 'Something cannot depend on itself, so nothing was saved. Choose two different records.');
  assert.equal((await link(a, b)).status, 201);
  await refused(link(a, b), 409, 'That relationship already exists, so nothing was saved. Open the existing one if you want to change it.');
  assert.equal(store.links(pid).length, 1);
});

test('a comment over 4000 characters says to shorten it', async () => {
  const { owner, pid } = await setup();
  await refused(owner('POST', `/api/entities/${pid}/comments`, { body: 'a'.repeat(4001) }), 400,
    'Comments can be at most 4000 characters. Shorten it, or split it into two comments.');
});

test('the design, issue brief and brief routes say which kind of record they need', async () => {
  const { owner, pid, store } = await setup();
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } }).id;
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'I' } }).id;
  await refused(owner('GET', `/api/entities/${task}/design-spec`), 400, 'Only a component has a design. Open a component and ask for its design there.');
  await refused(owner('GET', `/api/entities/${task}/issue-brief`), 400, 'That is not an issue, so no issue brief was made. Use the id of an issue (kaiju_list_issues shows them).');
  await refused(owner('GET', `/api/entities/${issue}/brief`), 400, 'Briefs are made for features or tasks. Open a feature or a task and ask for its brief there.');
});

test('approving many: a bad list or more than 500 says nothing was approved and what to send', async () => {
  const { owner, pid } = await setup();
  await refused(owner('POST', `/api/projects/${pid}/approve-many`, { ids: 'x' }), 400, 'Nothing was approved. Send "ids" as a list of record ids, each written as text.');
  await refused(owner('POST', `/api/projects/${pid}/approve-many`, { ids: [1] }), 400, 'Nothing was approved. Send "ids" as a list of record ids, each written as text.');
  await refused(owner('POST', `/api/projects/${pid}/approve-many`, { ids: Array.from({ length: 501 }, (_, i) => `id${i}`) }), 400,
    'Approve at most 500 at a time. Nothing was approved. Send the rest in a second request.');
});

test('a request from another website is refused in words, with 403 and nothing stored', async () => {
  const { call, store, pid } = await setup();
  const login = await call('POST', '/api/auth/login', { password: PW });
  const cookie = login.cookie!.split(';')[0];
  const before = store.list({}).length;
  await refused(call('POST', '/api/entities', { kind: 'task', project_id: pid, data: { name: 'x' } }, { cookie, origin: 'https://evil.example', host: 'planner.example' }), 403,
    'Blocked: this request came from another website, so it was refused and nothing was changed. Use the planner at its own address, or ask Claude Code to use its access token.');
  assert.equal(store.list({}).length, before);
});

test('an unknown token is told how to get a new one, still with 401', async () => {
  const { call } = await setup();
  await refused(call('GET', '/api/entities', undefined, { authorization: 'Bearer kpt_unknown' }), 401,
    'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.');
});

test('a token with an unknown power level lists the real ones', async () => {
  const { owner } = await setup();
  await refused(owner('POST', '/api/tokens', { name: 'bot', scope: 'god' }), 400, 'Unknown token power level. Use one of: drafts, manager, admin, full.');
});

test('a bulk import that cannot start says nothing was imported and what to send', async () => {
  const { owner, pid, store } = await setup();
  const imp = (b: unknown) => owner('POST', '/api/bulk', b);
  await refused(imp({}), 400, 'Nothing was imported. Provide "project_id" (existing project) or "project" (a new one).');
  await refused(imp({ project: { name: 'N' }, project_id: pid }), 400, 'Nothing was imported. Provide either "project" or "project_id", not both.');
  await refused(imp({ project: {} }), 400, 'Nothing was imported. The new project needs a name. Write it as "project": {"name": "..."}.');
  const task = (await owner('POST', '/api/entities', { kind: 'task', project_id: pid, data: { name: 'T' } })).json.id;
  await refused(imp({ project_id: task }), 400, 'Nothing was imported: "project_id" is the id of something that is not a project. Use the id of a project (kaiju_list_projects shows them).');
  await refused(imp({ project_id: pid, features: 'x' }), 400, 'Nothing was imported: "features" must be a list. Send it as a list of items, even when there is only one.');
  await refused(imp({ project_id: pid, links: 'x' }), 400, 'Nothing was imported: "links" must be a list. Send it as a list of relationships, even when there is only one.');
  assert.throws(() => bulkImport(store, null), (e: any) => e.status === 400 && e.message === 'Nothing was imported. Send a JSON object with "project_id" or "project", and lists such as "features" and "tasks".');
});

test('Chat on a record that is not a project says the project was not found, with code no_project', async () => {
  const { owner, pid, store } = await setup();
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } }).id;
  assert.equal((await owner('POST', '/api/experimental', { chat: true })).status, 200);
  const r = await owner('GET', `/api/projects/${task}/chat`);
  assert.equal(r.status, 404);
  assert.equal(r.json.error, 'That project was not found. It may have been deleted. Check which project you chose.');
  assert.equal(r.json.code, 'no_project');
});

test('no old terse wording is left in the server', async () => {
  const { readFileSync } = await import('node:fs');
  const src = ['store', 'app', 'bulk', 'chat'].map((f) => readFileSync(new URL(`../server/${f}.ts`, import.meta.url), 'utf8')).join('\n');
  for (const old of ["'project_id is required'", "'Send a list of ids.'", "HttpError(404, 'Not found')", "{ error: 'Not found' }", "'Project not found'", "'project_id is not a project'", 'is not a valid status'])
    assert.ok(!src.includes(old), `${old} is still in the server`);
});
