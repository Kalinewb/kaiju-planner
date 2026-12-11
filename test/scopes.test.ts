import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter, tokenMay, scopeNeeded } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const RANK = { drafts: 0, manager: 1, admin: 2, full: 3 } as const;
type Scope = keyof typeof RANK;
const SCOPES = Object.keys(RANK) as Scope[];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const limiter = new LoginLimiter();
  const app = createApp({ store, auth, trustProxy: true, limiter, filesDir: join(tempDir('kaiju-scopes-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string, name = `${scope} bot`) => { // each token is made from its own fresh sign-in
    const fresh = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
    const t = (await call('POST', '/api/tokens', { name, scope }, { cookie: fresh })).json;
    return { id: t.id as string, token: t.token as string, as: (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` }) };
  };
  return { db, store, auth, limiter, call, owner, mkToken };
}

/** Fresh records for one row of the table, made directly in the store so every row starts from the same state. */
function fixtures(store: Store) {
  const pid = store.create({ kind: 'project', data: { name: `P ${Math.random()}` } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Part' } }).id;
  const feat = store.create({ kind: 'feature', project_id: pid, data: { name: 'Feature' } }).id;
  const feat2 = store.create({ kind: 'feature', project_id: pid, data: { name: 'Feature 2' } }).id;
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Bug', problem: 'broken' } }).id;
  const link = store.addLink({ project_id: pid, from_id: feat, to_id: feat2, type: 'related', source: 'ai' }).id;
  const comment = store.addComment(part, 'a note').id;
  const gone = store.create({ kind: 'part', project_id: pid, data: { name: 'Gone' } }).id;
  const trash = store.remove(gone, false);
  return { pid, part, feat, feat2, issue, link, comment, trash, exportFile: store.export(pid) };
}
type Fx = ReturnType<typeof fixtures> & { otherToken: string };

// Every row is a valid request, so the only reason for a refusal is the token's power level.
// "min" is the weakest level that may do it; everything weaker must get a 403.
// "refusedAs" is set where a drafts token is stopped by the general route rule first, so the refusal names that level instead of "min".
const ROWS: { what: string; min: Scope; refusedAs?: Scope; m: string; p: (f: Fx) => string; b?: (f: Fx) => unknown }[] = [
  { what: 'read records', min: 'drafts', m: 'GET', p: () => '/api/entities' },
  { what: 'read a project', min: 'drafts', m: 'GET', p: (f) => `/api/projects/${f.pid}/snapshot` },
  { what: 'read Needs you', min: 'drafts', m: 'GET', p: (f) => `/api/projects/${f.pid}/attention` },
  { what: 'who am I', min: 'drafts', m: 'GET', p: () => '/api/whoami' },
  { what: 'add a draft', min: 'drafts', m: 'POST', p: () => '/api/entities', b: (f) => ({ kind: 'feature', project_id: f.pid, data: { name: 'New' } }) },
  { what: 'fill an empty field', min: 'drafts', m: 'PATCH', p: (f) => `/api/entities/${f.feat}`, b: () => ({ data: { problem: 'why' } }) },
  { what: 'suggest a relationship', min: 'drafts', m: 'POST', p: () => '/api/links', b: (f) => ({ project_id: f.pid, from_id: f.feat2, to_id: f.feat, type: 'depends_on' }) },
  { what: 'bulk dry run', min: 'drafts', m: 'POST', p: () => '/api/bulk', b: (f) => ({ project_id: f.pid, parts: [{ name: 'X' }], dry_run: true }) },
  { what: 'change a status', min: 'manager', m: 'POST', p: (f) => `/api/entities/${f.part}/status`, b: () => ({ status: 'In development', note: 'branch open' }) },
  { what: 'comment', min: 'manager', m: 'POST', p: (f) => `/api/entities/${f.part}/comments`, b: () => ({ body: 'hello' }) },
  { what: 'delete a record', min: 'manager', m: 'DELETE', p: (f) => `/api/entities/${f.part}?reason=duplicate` },
  { what: 'restore from trash', min: 'manager', m: 'POST', p: (f) => `/api/trash/${f.trash}/restore`, b: () => ({}) },
  { what: 'approve one', min: 'admin', m: 'POST', p: (f) => `/api/entities/${f.feat}/approve`, b: () => ({}) },
  { what: 'approve selected', min: 'admin', m: 'POST', p: (f) => `/api/projects/${f.pid}/approve-many`, b: (f) => ({ ids: [f.feat, f.feat2] }) },
  { what: 'verify an issue', min: 'admin', refusedAs: 'manager', m: 'POST', p: (f) => `/api/entities/${f.issue}/status`, b: () => ({ status: 'Verified', note: 'retested' }) },
  { what: "won't fix an issue", min: 'admin', refusedAs: 'manager', m: 'POST', p: (f) => `/api/entities/${f.issue}/status`, b: () => ({ status: "Won't fix", note: 'by design' }) },
  { what: 'confirm a relationship', min: 'admin', m: 'POST', p: (f) => `/api/links/${f.link}/confirm`, b: () => ({}) },
  { what: 'remove a relationship', min: 'admin', m: 'DELETE', p: (f) => `/api/links/${f.link}` },
  { what: 'create a brief', min: 'admin', m: 'POST', p: () => '/api/entities', b: (f) => ({ kind: 'brief', project_id: f.pid, data: { name: 'Brief', source_id: f.feat } }) },
  { what: 'reorder', min: 'admin', m: 'POST', p: () => '/api/reorder', b: (f) => ({ ids: [f.feat2, f.feat] }) },
  { what: 'delete a comment', min: 'admin', m: 'DELETE', p: (f) => `/api/comments/${f.comment}` },
  { what: 'read AI settings', min: 'admin', m: 'GET', p: () => '/api/ai/status' },
  { what: 'change AI settings', min: 'admin', m: 'POST', p: () => '/api/ai/settings', b: () => ({ model: 'claude-opus-5-5' }) },
  { what: 'import an export', min: 'admin', m: 'POST', p: () => '/api/import', b: (f) => f.exportFile },
  { what: 'delete a whole project', min: 'admin', refusedAs: 'manager', m: 'DELETE', p: (f) => `/api/entities/${f.pid}` },
  { what: 'purge one trash item', min: 'admin', m: 'DELETE', p: (f) => `/api/trash/${f.trash}` },
  { what: 'empty the trash', min: 'admin', m: 'POST', p: () => '/api/trash/empty', b: () => ({}) },
  { what: 'list tokens', min: 'full', m: 'GET', p: () => '/api/tokens' },
  { what: 'create a token', min: 'full', m: 'POST', p: () => '/api/tokens', b: () => ({ name: 'child', scope: 'drafts' }) },
  { what: 'revoke another token', min: 'full', m: 'DELETE', p: (f) => `/api/tokens/${f.otherToken}` },
  // last: it changes the password the next rows would not need anyway
  { what: 'change the password', min: 'full', m: 'POST', p: () => '/api/auth/change-password', b: () => ({ current: PW, next: 'another long password' }) },
];

for (const scope of SCOPES) {
  test(`power level "${scope}": allowed and refused endpoints`, async () => {
    const { store, mkToken } = await setup();
    const tok = await mkToken(scope);
    for (const row of ROWS) {
      const f: Fx = { ...fixtures(store), otherToken: (await mkToken('drafts', 'other')).id };
      const r = await tok.as(row.m, row.p(f), row.b?.(f));
      const label = `${scope}: ${row.what} (${row.m} ${row.p(f)}) -> ${r.status} ${r.text.slice(0, 160)}`;
      if (RANK[scope] >= RANK[row.min]) assert.ok(r.status < 400, label);
      else {
        assert.equal(r.status, 403, label);
        const need = scope === 'drafts' && row.refusedAs ? row.refusedAs : row.min; // the level the refusal must name
        assert.equal(r.json.needs_scope, need, label);
        assert.equal(r.json.token_scope, scope, label);
        assert.ok(r.json.error.includes(`"${need}"`), label);
      }
    }
  });
}

test('the scope rule is one function: admin is the owner minus password and tokens, full is everything', () => {
  for (const [m, p] of [['POST', '/api/entities/x/approve'], ['POST', '/api/trash/empty'], ['POST', '/api/import'], ['DELETE', '/api/entities/x'], ['POST', '/api/some-future-owner-route']])
    assert.ok(tokenMay('admin', m, p), `${m} ${p}`);
  for (const [m, p] of [['POST', '/api/auth/change-password'], ['GET', '/api/tokens'], ['POST', '/api/tokens'], ['DELETE', '/api/tokens/x']]) {
    assert.ok(!tokenMay('admin', m, p), `${m} ${p}`); assert.ok(tokenMay('full', m, p), `${m} ${p}`);
    assert.equal(scopeNeeded(m, p), 'full');
  }
  assert.equal(scopeNeeded('POST', '/api/entities/x/approve'), 'admin');
  assert.equal(scopeNeeded('POST', '/api/entities/x/comments'), 'manager');
  assert.equal(scopeNeeded('POST', '/api/entities'), 'drafts');
  assert.ok(!tokenMay('something-else', 'POST', '/api/entities/x/status')); // unknown level: drafts powers, as before
  assert.ok(tokenMay('something-else', 'POST', '/api/entities'));
});

test('a drafts token asking to approve is told exactly which power level it needs', async () => {
  const { store, mkToken } = await setup();
  const f = fixtures(store);
  const r = await (await mkToken('drafts')).as('POST', `/api/entities/${f.feat}/approve`, {});
  assert.equal(r.status, 403); assert.equal(r.json.needs_scope, 'admin'); assert.equal(r.json.token_scope, 'drafts');
  assert.match(r.json.error, /cannot do that.*"drafts".*needs "admin"/);
  const m = await (await mkToken('manager')).as('POST', `/api/entities/${f.issue}/status`, { status: 'Verified', note: 'retested' });
  assert.equal(m.status, 403); assert.match(m.json.error, /"admin" or "full" token; this one is "manager"/);
  assert.equal(store.get(f.feat).approved, null); assert.equal(store.get(f.issue).status, 'Open');
});

test('history: every token write names the token and its power level; your own changes do not', async () => {
  const { store, owner, mkToken } = await setup();
  const f = fixtures(store);
  const admin = await mkToken('admin', 'Agent A'); const mgr = await mkToken('manager', 'Laptop'); const full = await mkToken('full', 'Root agent');
  await admin.as('POST', `/api/entities/${f.feat}/approve`, {});
  await admin.as('POST', `/api/projects/${f.pid}/approve-many`, { ids: [f.feat2] });
  await admin.as('POST', `/api/entities/${f.issue}/status`, { status: 'Verified', note: 'retested on 1.2.0' });
  await admin.as('POST', `/api/links/${f.link}/confirm`, {});
  await admin.as('POST', '/api/ai/settings', { model: 'claude-opus-5-5' });
  await admin.as('POST', '/api/trash/empty', {});
  await mgr.as('POST', `/api/entities/${f.part}/status`, { status: 'In development', note: 'branch open' });
  await full.as('POST', '/api/tokens', { name: 'made by agent' });
  await owner('PATCH', `/api/entities/${f.part}`, { data: { purpose: 'mine' } });
  const all = store.history(null, 500);
  const by = (via: string) => all.filter((h: any) => h.via === via);
  const a = by('Agent A (admin token)');
  assert.ok(a.every((h: any) => h.actor === 'Claude Code'));
  assert.equal(a.filter((h: any) => h.action === 'approved').length, 2);
  assert.ok(a.some((h: any) => /^Claude Code approved feature "Feature"/.test(h.summary)));
  assert.ok(a.some((h: any) => /Open → Verified \(reason: retested on 1.2.0\)/.test(h.summary)));
  assert.ok(a.some((h: any) => /Claude Code confirmed a possible relationship/.test(h.summary)));
  assert.ok(a.some((h: any) => h.summary === 'Changed the Claude assistant settings'));
  assert.ok(a.some((h: any) => h.summary === 'Emptied the trash (permanently)'));
  const m = by('Laptop (manager token)');
  assert.equal(m.length, 2); assert.ok(m.every((h: any) => h.actor === 'Claude Code')); // status + its reason comment, attributed as before
  assert.ok(by('Root agent (full token)').some((h: any) => h.summary === 'Created an access token'));
  const mine: any = all.find((h: any) => h.action === 'edited' && h.entity_id === f.part);
  assert.equal(mine.actor, 'You'); assert.equal(mine.via, null);
  // the token's comment shows Claude Code, not "You"
  const c = (await owner('GET', `/api/entities/${f.issue}/comments`)).json;
  assert.ok(c.some((x: any) => x.author === 'Claude Code' && /retested/.test(x.body)));
  // a rejected request leaves no trace
  const before = store.history(null, 500).length;
  await admin.as('POST', `/api/entities/${f.feat}/approve`, { nonsense: true }).then(() => null);
  await admin.as('POST', '/api/ai/settings', { model: 'not-a-model' });
  assert.equal(store.history(null, 500).length, before + 1); // only the (valid) re-approval
});

test('admin and full act as the owner but their own additions are still drafts until approved', async () => {
  const { store, owner, mkToken } = await setup();
  const f = fixtures(store);
  const admin = await mkToken('admin');
  const feat = (await admin.as('POST', '/api/entities', { kind: 'feature', project_id: f.pid, data: { name: 'Agent idea', description: 'does a thing', original_input: 'fake' }, status: 'Idea' })).json;
  assert.equal(feat.approved, null); assert.equal(feat.status, 'Idea'); assert.equal(feat.prov.description, 'ai'); assert.equal(feat.data.original_input, '');
  // it may change your text (owner powers), and what it wrote is labelled as Claude's
  const ed = (await admin.as('PATCH', `/api/entities/${f.part}`, { data: { purpose: 'rewritten by agent' } })).json;
  assert.equal(ed.prov.purpose, 'ai');
  const ap = (await admin.as('POST', `/api/entities/${feat.id}/approve`, {})).json;
  assert.ok(ap.approved); assert.equal(ap.status, 'Approved');
  // Completed with a reason counts as confirmed; without either it asks, like it asks you
  assert.equal((await admin.as('POST', `/api/entities/${feat.id}/status`, { status: 'Completed' })).status, 409);
  assert.equal((await admin.as('POST', `/api/entities/${feat.id}/status`, { status: 'Completed', note: 'merged as abc123' })).json.status, 'Completed');
  assert.equal((await owner('GET', `/api/entities/${feat.id}`)).json.entity.status, 'Completed');
});

test('a full token cannot revoke the token it is using; it can revoke others; you can revoke it', async () => {
  const { owner, mkToken } = await setup();
  const full = await mkToken('full'); const other = await mkToken('drafts', 'other');
  const self = await full.as('DELETE', `/api/tokens/${full.id}`);
  assert.equal(self.status, 409); assert.match(self.json.error, /cannot revoke itself/);
  assert.equal((await full.as('GET', '/api/whoami')).json.scope, 'full'); // still works, nothing half-done
  assert.equal((await full.as('DELETE', `/api/tokens/${other.id}`)).status, 200);
  assert.equal((await other.as('GET', '/api/entities')).status, 401);
  const child = (await full.as('POST', '/api/tokens', { name: 'child', scope: 'admin' })).json;
  assert.match(child.token, /^kpt_/);
  assert.ok(!(await full.as('GET', '/api/tokens')).text.includes(child.token)); // listing never shows a token
  assert.equal((await owner('DELETE', `/api/tokens/${full.id}`)).status, 200);
  assert.equal((await full.as('GET', '/api/whoami')).status, 401);
});

test('a full token changing the password: no login cookie, you are logged out, wrong guesses are rate-limited', async () => {
  const s1 = await setup(); const full = await s1.mkToken('full'); const other = await s1.mkToken('full', 'other agent');
  for (let i = 0; i < 5; i++) assert.equal((await full.as('POST', '/api/auth/change-password', { current: 'wrong guess!!', next: 'another long password' })).status, 401);
  assert.equal((await full.as('POST', '/api/auth/change-password', { current: PW, next: 'another long password' })).status, 429);
  assert.ok(s1.auth.check(PW)); // unchanged
  // the lockout belongs to that token: it can still work, and other tokens from the same address are not locked out
  assert.equal((await full.as('GET', '/api/whoami')).status, 200);
  assert.equal((await other.as('GET', '/api/whoami')).status, 200);
  assert.equal((await other.as('POST', '/api/auth/change-password', { current: PW, next: 'another long password' })).status, 200);
  assert.equal((await full.as('GET', '/api/whoami')).status, 200); // tokens survive a password change
  const s2 = await setup(); const f2 = await s2.mkToken('full');
  const r = await f2.as('POST', '/api/auth/change-password', { current: PW, next: 'another long password' });
  assert.equal(r.status, 200); assert.equal(r.cookie, null);
  assert.ok(s2.auth.check('another long password'));
  assert.equal((await s2.owner('GET', '/api/entities')).status, 401); // everyone logged in has to log in again
  assert.equal((await f2.as('GET', '/api/entities')).status, 200); // tokens keep working until revoked
});

test('admin and full tokens still need HTTPS over the internet, and bad tokens are still rate-limited', async () => {
  const { call, mkToken } = await setup();
  const full = await mkToken('full');
  const off = await call('GET', '/api/whoami', undefined, { authorization: `Bearer ${full.token}`, 'x-forwarded-for': '8.8.8.8', 'x-forwarded-proto': 'http' });
  assert.equal(off.status, 403);
  const on = await call('GET', '/api/whoami', undefined, { authorization: `Bearer ${full.token}`, 'x-forwarded-for': '8.8.8.8', 'x-forwarded-proto': 'https' });
  assert.equal(on.status, 200);
  for (let i = 0; i < 5; i++) await call('GET', '/api/entities', undefined, { authorization: `Bearer kpt_${'x'.repeat(40)}`, 'x-forwarded-for': '8.8.4.4', 'x-forwarded-proto': 'https' });
  assert.equal((await call('GET', '/api/whoami', undefined, { authorization: `Bearer ${full.token}`, 'x-forwarded-for': '8.8.4.4', 'x-forwarded-proto': 'https' })).status, 200);
  assert.equal((await call('GET', '/api/whoami', undefined, { authorization: `Bearer kpt_${'x'.repeat(40)}`, 'x-forwarded-for': '8.8.4.4', 'x-forwarded-proto': 'https' })).status, 429);
});

test('older databases gain the history "via" column and keep their tokens\' power levels', () => {
  const file = join(tempDir('kaiju-old-'), 'old.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE history (id TEXT PRIMARY KEY, project_id TEXT, entity_id TEXT, kind TEXT, action TEXT NOT NULL, summary TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, before TEXT, after TEXT); INSERT INTO history VALUES ('h1',NULL,NULL,NULL,'created','old row','You','2025-01-01',NULL,NULL);");
  old.exec("CREATE TABLE api_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used TEXT); INSERT INTO api_tokens VALUES ('t1','old','abc','2025-01-01',NULL);");
  old.close();
  const db = openDb(file);
  const h = new Store(db).history(null) as any[];
  assert.equal(h[0].summary, 'old row'); assert.equal(h[0].via, null);
  assert.equal((db.prepare('SELECT scope FROM api_tokens').get() as any).scope, 'drafts');
  db.close();
});

test('import with a token: cannot reach into existing projects or speak as you; your own import is unchanged', async () => {
  for (const scope of ['admin', 'full']) {
    const { store, owner, mkToken } = await setup();
    const tok = await mkToken(scope, 'Importer');
    const victim = store.create({ kind: 'project', data: { name: 'Mine' } }).id;
    const vf = store.create({ kind: 'feature', project_id: victim, data: { name: 'My feature' } }).id;
    const ownerRowsBefore = store.history(victim, 1000).length;
    const at = new Date().toISOString();
    const file = {
      format: 'kaiju-planner-export', version: 1,
      entities: [
        { id: 'np', kind: 'project', project_id: null, status: 'Defining', title: 'New', data: { name: 'New' }, prov: { name: 'user' }, flags: {}, approved: { name: 'New' }, approved_at: at, created_at: at, updated_at: at },
        { id: 'nf', kind: 'feature', project_id: 'np', status: 'Approved', title: 'F', data: { name: 'F', description: 'owner words?', original_input: 'fake' }, prov: { description: 'user' }, flags: {}, approved: { name: 'F' }, approved_at: at, created_at: at, updated_at: at },
        { id: 'smuggled', kind: 'feature', project_id: victim, status: 'Proposed', title: 'Smuggled', data: { name: 'Smuggled' }, prov: {}, flags: {}, approved: null, created_at: at, updated_at: at },
      ],
      revisions: [{ entity_id: vf, approved_at: at, data: { name: 'forged' } }],
      links: [{ project_id: victim, from_id: vf, to_id: vf, type: 'related', confirmed: true, source: 'user', created_at: at }],
      comments: [{ entity_id: vf, project_id: victim, author: 'You', body: 'forged in your project', at }, { entity_id: 'nf', project_id: 'np', author: 'You', body: 'claims to be you', at }],
      history: [
        { project_id: victim, entity_id: vf, kind: 'feature', action: 'created', summary: 'forged', actor: 'You', at, via: null },
        { project_id: 'np', entity_id: vf, kind: 'feature', action: 'approved', summary: 'You approved feature "F"', actor: 'You', at, via: null },
      ],
    };
    const r = await tok.as('POST', '/api/import', file);
    assert.equal(r.status, 200, r.text); assert.equal(r.json.imported, 2); assert.equal(r.json.skipped, 3); // the smuggled feature, link and comment (history and revisions are never taken from a token import)
    // nothing reached the existing project
    assert.equal(store.list({ project_id: victim }).length, 1);
    assert.equal(store.comments(vf).length, 0); assert.equal(store.revisions(vf).length, 0); assert.equal(store.links(victim).length, 0);
    assert.equal(store.history(victim, 1000).length, ownerRowsBefore);
    // what did arrive speaks for the token, not for you
    const np = r.json.projects[0];
    const hist = store.history(np, 1000) as any[];
    assert.equal(hist.length, 1); assert.equal(hist[0].summary, 'Project imported from an export file'); // the file's history is not copied
    assert.ok(hist.every((h) => h.actor !== 'You' && h.via === `Importer (${scope} token)`), JSON.stringify(hist.map((h) => [h.actor, h.via])));
    assert.ok(hist.every((h) => h.entity_id !== vf)); // a history row cannot point at your record
    const nf = store.list({ project_id: np, kind: 'feature' })[0];
    assert.equal(nf.approved, null); assert.equal(nf.prov.description, 'ai'); assert.equal(nf.data.original_input, '');
    assert.equal(store.get(np).approved, null);
    assert.equal(nf.status, KINDS.feature.statuses![0]); assert.equal(store.get(np).status, KINDS.project.statuses![0]); // fresh draft statuses
    assert.equal(store.comments(nf.id).length, 1);
    assert.ok(store.comments(nf.id).every((c) => c.author === 'Claude Code (Importer)'));
    // the same file imported by you keeps its authors and approvals, and still cannot reach into your project
    const o = (await owner('POST', '/api/import', file)).json;
    const of = store.list({ project_id: o.projects[0], kind: 'feature' })[0];
    assert.ok(of.approved); assert.equal(of.status, 'Approved'); assert.equal(store.comments(of.id)[0].author, 'You');
    assert.ok((store.history(o.projects[0], 1000) as any[]).some((h) => h.summary === 'You approved feature "F"')); // your history comes along
    assert.equal(store.list({ project_id: victim }).length, 1); assert.equal(store.comments(vf).length, 0);
  }
});

test('an owner export still round-trips through import with comments, links, revisions and history', async () => {
  const { store, owner } = await setup();
  const f = fixtures(store);
  store.approve(f.feat); store.update(f.feat, { data: { description: 'v2' } }); store.approve(f.feat);
  store.confirmLink(f.link);
  const file = (await owner('GET', `/api/export?project=${f.pid}`)).json;
  const r = (await owner('POST', '/api/import', file)).json;
  const np = r.projects[0];
  assert.equal(r.imported, file.entities.length);
  const feat = store.list({ project_id: np, kind: 'feature' }).find((e) => e.title === 'Feature')!;
  assert.ok(feat.approved); assert.equal(store.revisions(feat.id).length, 1);
  assert.equal(store.links(np).length, 1); assert.equal(store.links(np)[0].confirmed, true);
  assert.ok(store.comments(store.list({ project_id: np, kind: 'part' }).find((p) => p.title === 'Part')!.id).length >= 1);
  assert.ok((store.history(np, 1000) as any[]).filter((h) => h.actor === 'You').length >= file.history.length);
});

test('password guessing has no way around the limit: a locked token cannot mint tokens, and the address is limited too', async () => {
  const { mkToken, auth } = await setup();
  const a = await mkToken('full', 'A');
  // B, C and D are made before A is locked, each from its own sign-in
  const [b, c, d] = [(await mkToken('full', 'B')).as, (await mkToken('full', 'C')).as, (await mkToken('full', 'D')).as];
  const wrong = { current: 'wrong guess!!', next: 'another long password' };
  for (let i = 0; i < 5; i++) assert.equal((await a.as('POST', '/api/auth/change-password', wrong)).status, 401);
  assert.equal((await a.as('POST', '/api/auth/change-password', wrong)).status, 429); // A is locked
  const mint = await a.as('POST', '/api/tokens', { name: 'E', scope: 'full' });
  assert.equal(mint.status, 429); assert.match(mint.json.error, /cannot create tokens/); // the exact bypass is closed
  // B has its own 5 tries, but every wrong try also counts against the address (15 in total)
  for (let i = 0; i < 5; i++) assert.equal((await b('POST', '/api/auth/change-password', wrong)).status, 401);
  assert.equal((await b('POST', '/api/auth/change-password', wrong)).status, 429);
  for (let i = 0; i < 5; i++) assert.equal((await c('POST', '/api/auth/change-password', wrong)).status, 401); // tries 11-15
  const dTry = await d('POST', '/api/auth/change-password', { current: PW, next: 'another long password' });
  assert.equal(dTry.status, 429); // D never guessed, but the address is locked now, even with the right password
  assert.equal((await d('POST', '/api/tokens', { name: 'F' })).status, 429); // and it cannot mint a way out either
  assert.ok(auth.check(PW));
  assert.equal((await d('GET', '/api/whoami')).status, 200); // the lock is on password attempts, not on normal work
});
