import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter, tokenMay, scopeNeeded } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const RANK = { drafts: 0, manager: 1, admin: 2, full: 3 } as const;
type Scope = keyof typeof RANK;
const SCOPES = Object.keys(RANK) as Scope[];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const limiter = new LoginLimiter();
  const app = createApp({ store, auth, trustProxy: true, limiter, filesDir: join(mkdtempSync(join(tmpdir(), 'kaiju-scopes-')), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string, name = `${scope} bot`) => {
    const t = (await owner('POST', '/api/tokens', { name, scope })).json;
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
const ROWS: { what: string; min: Scope; m: string; p: (f: Fx) => string; b?: (f: Fx) => unknown }[] = [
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
  { what: 'verify an issue', min: 'admin', m: 'POST', p: (f) => `/api/entities/${f.issue}/status`, b: () => ({ status: 'Verified', note: 'retested' }) },
  { what: "won't fix an issue", min: 'admin', m: 'POST', p: (f) => `/api/entities/${f.issue}/status`, b: () => ({ status: "Won't fix", note: 'by design' }) },
  { what: 'confirm a relationship', min: 'admin', m: 'POST', p: (f) => `/api/links/${f.link}/confirm`, b: () => ({}) },
  { what: 'remove a relationship', min: 'admin', m: 'DELETE', p: (f) => `/api/links/${f.link}` },
  { what: 'create a brief', min: 'admin', m: 'POST', p: () => '/api/entities', b: (f) => ({ kind: 'brief', project_id: f.pid, data: { name: 'Brief', source_id: f.feat } }) },
  { what: 'reorder', min: 'admin', m: 'POST', p: () => '/api/reorder', b: (f) => ({ ids: [f.feat2, f.feat] }) },
  { what: 'delete a comment', min: 'admin', m: 'DELETE', p: (f) => `/api/comments/${f.comment}` },
  { what: 'read AI settings', min: 'admin', m: 'GET', p: () => '/api/ai/status' },
  { what: 'change AI settings', min: 'admin', m: 'POST', p: () => '/api/ai/settings', b: () => ({ model: 'claude-opus-5-5' }) },
  { what: 'import an export', min: 'admin', m: 'POST', p: () => '/api/import', b: (f) => f.exportFile },
  { what: 'delete a whole project', min: 'admin', m: 'DELETE', p: (f) => `/api/entities/${f.pid}` },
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
        assert.match(r.json.error, /admin|full|manager/, label); // the refusal names the power level that is needed
        if (r.json.needs_scope) assert.ok(RANK[r.json.needs_scope as Scope] > RANK[scope], label);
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
  const s1 = await setup(); const full = await s1.mkToken('full');
  for (let i = 0; i < 5; i++) assert.equal((await full.as('POST', '/api/auth/change-password', { current: 'wrong guess!!', next: 'another long password' })).status, 401);
  assert.equal((await full.as('POST', '/api/auth/change-password', { current: PW, next: 'another long password' })).status, 429);
  assert.ok(s1.auth.check(PW)); // unchanged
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
  assert.equal((await call('GET', '/api/whoami', undefined, { authorization: `Bearer ${full.token}`, 'x-forwarded-for': '8.8.4.4', 'x-forwarded-proto': 'https' })).status, 429);
});

test('older databases gain the history "via" column and keep their tokens\' power levels', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'kaiju-old-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE history (id TEXT PRIMARY KEY, project_id TEXT, entity_id TEXT, kind TEXT, action TEXT NOT NULL, summary TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, before TEXT, after TEXT); INSERT INTO history VALUES ('h1',NULL,NULL,NULL,'created','old row','You','2025-01-01',NULL,NULL);");
  old.exec("CREATE TABLE api_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used TEXT); INSERT INTO api_tokens VALUES ('t1','old','abc','2025-01-01',NULL);");
  old.close();
  const db = openDb(file);
  const h = new Store(db).history(null) as any[];
  assert.equal(h[0].summary, 'old row'); assert.equal(h[0].via, null);
  assert.equal((db.prepare('SELECT scope FROM api_tokens').get() as any).scope, 'drafts');
});
