// Pictures on issues, server and shared half: a screenshot names its issue in a hidden field, and nothing else is stored.
// Off by default; the brief only mentions pictures while "Pictures on issues" is on.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { EXPERIMENTAL_KEYS } from '../server/experimental.ts';
import { KINDS } from '../shared/schema.ts';
import { buildIssueBrief } from '../shared/issue-brief.ts';
import { picturesOf, pictureCounts } from '../shared/issue-pictures.ts';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 9]);
const PICTURES_LINE = /^- \*\*Pictures:\*\* (\d+) \(look at them with kaiju_see_pictures\)$/m;

async function planner() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kaiju-issue-pictures-'));
  made.push(dataDir);
  const filesDir = join(dataDir, 'files');
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { ...from, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, json: res.headers.get('content-type')?.includes('json') ? JSON.parse(bytes.toString('utf8')) : null, bytes };
  };
  const upload = async (bytes: Buffer, name = 'screen.png') => {
    const res = await app.request('/api/files', { method: 'POST', headers: { ...from, cookie, 'x-filename': name }, body: new Uint8Array(bytes) });
    assert.equal(res.status, 201);
    return (await res.json()).id as string;
  };
  const setOn = async (on: boolean) => assert.equal((await call('POST', '/api/experimental', { issue_pictures: on })).status, 200);
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const issue = (project_id: string, name: string) => store.create({ kind: 'issue', project_id, data: { name, problem: 'It breaks.' } });
  const shot = async (project_id: string, name: string, issue_id?: string, bytes = PNG) =>
    store.create({ kind: 'shot', project_id, data: { name, file: await upload(bytes), ...(issue_id ? { issue_id } : {}) } });
  const count = (kind: string) => (db.prepare('SELECT COUNT(*) AS n FROM entities WHERE kind = ?').get(kind) as { n: number }).n;
  return { db, store, app, auth, call, upload, setOn, project, issue, shot, count, filesDir };
}

const fake = (id: string, created_at: string, issue_id = '') => ({ id, created_at, data: issue_id ? { issue_id } : {} as Record<string, string> });

test('picturesOf: only the issue\'s pictures, oldest first; pictureCounts: how many each issue has', () => {
  const shots = [fake('c', '2026-03-03', 'i1'), fake('a', '2026-03-01', 'i1'), fake('x', '2026-03-02', 'i2'), fake('none', '2026-03-01'), fake('b', '2026-03-02', 'i1')];
  assert.deepEqual(picturesOf(shots, 'i1').map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(picturesOf(shots, 'i2').map((s) => s.id), ['x']);
  assert.deepEqual(picturesOf(shots, 'nobody'), []);
  assert.deepEqual(picturesOf(shots, ''), []); // a screenshot without an issue belongs to none
  assert.deepEqual(pictureCounts(shots), { i1: 3, i2: 1 });
  assert.deepEqual(pictureCounts([]), {});
  assert.deepEqual(picturesOf([fake('p', 'same', 'i'), fake('q', 'same', 'i')], 'i').map((s) => s.id), ['p', 'q']); // equal times keep their order
});

test('the setting exists, is off by default and is the only one added', async () => {
  assert.equal(EXPERIMENTAL_KEYS.issue_pictures, 'exp_issue_pictures');
  const p = await planner();
  assert.equal((await p.call('GET', '/api/experimental')).json.issue_pictures, false);
  await p.setOn(true);
  assert.equal((await p.call('GET', '/api/experimental')).json.issue_pictures, true);
});

test('the link is one hidden reference field on a screenshot', () => {
  const f = KINDS.shot.fields.find((x) => x.key === 'issue_id')!;
  assert.deepEqual(f, { key: 'issue_id', label: 'Issue it shows', type: 'ref', refKind: 'issue', hidden: true });
  assert.deepEqual(KINDS.shot.fields.map((x) => x.key), ['name', 'part_id', 'source', 'caption', 'file', 'taken_on', 'issue_id']);
});

test('a screenshot can name an issue of its own project, with the setting off or on', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const bug = p.issue(pid, 'Cart is empty');
  const file = await p.upload(PNG);
  for (const on of [false, true]) {
    await p.setOn(on);
    const r = await p.call('POST', '/api/entities', { kind: 'shot', project_id: pid, data: { name: `Cart ${on}`, file, issue_id: bug.id } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.data.issue_id, bug.id);
    assert.equal(r.json.ignored_fields, undefined);
  }
});

test('an issue of another project, or a record that is not an issue, is refused and nothing is saved', async () => {
  const p = await planner();
  const shop = p.project('Shop'); const blog = p.project('Blog');
  const elsewhere = p.issue(blog, 'Header is cut off');
  const feature = p.store.create({ kind: 'feature', project_id: shop, data: { name: 'Cart' } });
  const file = await p.upload(PNG);
  const before = p.count('shot');
  for (const id of [elsewhere.id, feature.id, 'no-such-id']) {
    const r = await p.call('POST', '/api/entities', { kind: 'shot', project_id: shop, data: { name: 'Bad', file, issue_id: id } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, '"Issue it shows" points to something that does not exist in this project');
  }
  assert.equal(p.count('shot'), before);
});

test('a screenshot without issue_id is saved and answered as before', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const file = await p.upload(PNG);
  const r = await p.call('POST', '/api/entities', { kind: 'shot', project_id: pid, data: { name: 'Plain', file, caption: 'x' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.data.issue_id ?? '', '');
  assert.equal(r.json.ignored_fields, undefined);
});

test('deleting an issue keeps its pictures, and restoring the issue brings the links back', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const bug = p.issue(pid, 'Cart is empty');
  const a = await p.shot(pid, 'Before', bug.id); const b = await p.shot(pid, 'After', bug.id, JPEG);
  // The delete question names the pictures, as it does for any record that others point to.
  const asked = await p.call('DELETE', `/api/entities/${bug.id}`);
  assert.equal(asked.status, 409);
  assert.deepEqual(asked.json.references.map((r: any) => [r.id, r.kind, r.field]).sort(), [[a.id, 'shot', 'Issue it shows'], [b.id, 'shot', 'Issue it shows']].sort());
  assert.equal(p.count('shot'), 2); assert.equal(p.count('issue'), 1);
  const gone = await p.call('DELETE', `/api/entities/${bug.id}?force=1&reason=${encodeURIComponent('duplicate')}`);
  assert.equal(gone.status, 200, JSON.stringify(gone.json));
  assert.equal(p.count('issue'), 0);
  assert.equal(p.count('shot'), 2);
  for (const s of [a, b]) assert.ok(!p.store.get(s.id).data.issue_id, 'the link is cleared while the issue is deleted');
  assert.equal((await p.call('GET', `/api/files/${a.data.file}`)).status, 200); // the picture itself is still there
  assert.equal((await p.call('POST', `/api/trash/${gone.json.trash_id}/restore`)).status, 200);
  assert.equal(p.count('issue'), 1);
  assert.deepEqual(picturesOf(p.store.list({ project_id: pid, kind: 'shot' }), bug.id).map((s) => s.id).sort(), [a.id, b.id].sort());
});

test('export then import keeps each picture on the right new issue, with the picture itself', async () => {
  const p = await planner();
  const pid = p.project('Shop');
  const first = p.issue(pid, 'Cart is empty'); const second = p.issue(pid, 'Logo is blurry');
  await p.shot(pid, 'Cart', first.id, PNG); await p.shot(pid, 'Logo', second.id, JPEG); await p.shot(pid, 'Loose');
  const file = (await p.call('GET', `/api/export?project=${pid}`)).json;
  const r = await p.call('POST', '/api/import', file);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const into = r.json.projects[0];
  assert.notEqual(into, pid);
  const issues = p.store.list({ project_id: into, kind: 'issue' });
  const shots = p.store.list({ project_id: into, kind: 'shot' });
  assert.equal(shots.length, 3);
  const cart = issues.find((i) => i.title === 'Cart is empty')!; const logo = issues.find((i) => i.title === 'Logo is blurry')!;
  assert.notEqual(cart.id, first.id); assert.notEqual(logo.id, second.id);
  assert.deepEqual(picturesOf(shots, cart.id).map((s) => s.title), ['Cart']);
  assert.deepEqual(picturesOf(shots, logo.id).map((s) => s.title), ['Logo']);
  assert.equal(shots.find((s) => s.title === 'Loose')!.data.issue_id ?? '', '');
  assert.deepEqual((await p.call('GET', `/api/files/${picturesOf(shots, cart.id)[0].data.file}`)).bytes, PNG);
  assert.deepEqual((await p.call('GET', `/api/files/${picturesOf(shots, logo.id)[0].data.file}`)).bytes, JPEG);
});

/** The brief of one issue, and the brief of the list, as the owner's login gets them. */
async function briefs(p: Awaited<ReturnType<typeof planner>>, pid: string, issueId: string) {
  const one = (await p.call('GET', `/api/entities/${issueId}/issue-brief`)).json.markdown as string;
  const list = (await p.call('GET', `/api/projects/${pid}/issues-brief?status=open`)).json.markdown as string;
  return { one, list };
}

test('the brief has the Pictures line only while the setting is on and the issue has pictures', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const bug = p.issue(pid, 'Cart is empty'); const bare = p.issue(pid, 'Logo is blurry');
  const offBefore = await briefs(p, pid, bug.id);
  await p.shot(pid, 'Before', bug.id); await p.shot(pid, 'After', bug.id);
  // Off: pictures are linked, and the brief is exactly what it was.
  assert.deepEqual(await briefs(p, pid, bug.id), offBefore);
  assert.doesNotMatch(offBefore.one + offBefore.list, /Pictures|kaiju_see_pictures/);
  await p.setOn(true);
  const on = await briefs(p, pid, bug.id);
  assert.match(on.one, PICTURES_LINE);
  assert.equal(PICTURES_LINE.exec(on.one)![1], '2');
  assert.equal(on.one.match(/\*\*Pictures:\*\*/g)!.length, 1);
  assert.ok(on.one.includes('- **Pictures:** 2 (look at them with kaiju_see_pictures)'));
  // In the list, only the issue that has pictures gets a line.
  assert.equal(on.list.match(/\*\*Pictures:\*\*/g)!.length, 1);
  const section = (md: string, title: string) => md.split('\n## ').find((x) => x.startsWith(title)) ?? '';
  assert.match(section(on.list, 'Cart is empty'), PICTURES_LINE);
  assert.doesNotMatch(section(on.list, 'Logo is blurry'), /Pictures/);
  assert.equal((await briefs(p, pid, bare.id)).one.includes('Pictures'), false);
  // The id of a picture or of an issue is never in the text: the owner can copy a brief too.
  assert.ok(!on.one.includes(bug.id));
  await p.setOn(false);
  assert.deepEqual(await briefs(p, pid, bug.id), offBefore);
});

test('buildIssueBrief: without the new input, or with no counts, the text is the same byte for byte', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const bug = p.issue(pid, 'Cart is empty');
  const base = { issues: [bug], parts: [], features: [], comments: {} };
  const today = buildIssueBrief(base);
  assert.equal(buildIssueBrief({ ...base, pictures: undefined }), today);
  assert.equal(buildIssueBrief({ ...base, pictures: {} }), today);
  assert.equal(buildIssueBrief({ ...base, pictures: { [bug.id]: 0 } }), today);
  assert.equal(buildIssueBrief({ ...base, pictures: { other: 4 } }), today);
  const withOne = buildIssueBrief({ ...base, pictures: { [bug.id]: 1 } });
  assert.equal(withOne.replace('- **Pictures:** 1 (look at them with kaiju_see_pictures)\n', ''), today);
});

test('every token level reads the brief the same way', async () => {
  const p = await planner();
  const pid = p.project('Shop'); const bug = p.issue(pid, 'Cart is empty');
  await p.shot(pid, 'Before', bug.id);
  await p.setOn(true);
  const tokens = new ApiTokens(p.db);
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const { token } = tokens.create(scope, scope);
    const res = await p.app.request(`/api/entities/${bug.id}/issue-brief`, { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' } });
    assert.equal(res.status, 200, scope);
    assert.match((await res.json()).markdown, PICTURES_LINE, scope);
  }
});
