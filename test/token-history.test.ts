// What a token's write leaves in History: one plain sentence, never a raw "POST /api/..." line.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const RAW = /^(GET|POST|PUT|PATCH|DELETE) \//;
/** The stand-in for a change with no sentence of its own. Seeing it for a route below means that route needs one. */
const GENERIC = 'Made a change with an access token';
const plain = (summary: string) => { assert.doesNotMatch(summary, RAW); assert.notEqual(summary, GENERIC); };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-token-history-')); temps.push(dir);
  const hooks: { whileClaudeThinks?: () => Promise<unknown> } = {};
  const fetchImpl = async () => {
    await hooks.whileClaudeThinks?.();
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'An answer.' }] }) };
  };
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(dir, 'files'), fetchImpl });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const body = b === undefined ? undefined : b instanceof Uint8Array ? new Uint8Array(b) : JSON.stringify(b);
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string, name = `${scope} bot`) => {
    const t = (await owner('POST', '/api/tokens', { name, scope })).json;
    return { id: t.id as string, token: t.token as string, name, scope, as: (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` }) };
  };
  assert.equal((await owner('POST', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000', enabled: true })).status, 200);
  assert.equal((await owner('POST', '/api/experimental', { team_page: true, chat: true, chat_receipts: true })).status, 200);

  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Part' } }).id;
  const feat = store.create({ kind: 'feature', project_id: pid, data: { name: 'Feature' } }).id;
  const feat2 = store.create({ kind: 'feature', project_id: pid, data: { name: 'Feature 2' } }).id;

  type Token = Awaited<ReturnType<typeof mkToken>>;
  /** Makes one write and returns the History entries it added. */
  const added = async (tok: Token, m: string, p: string, b?: unknown) => {
    const before = new Set(store.history(null, 500).map((h: any) => h.id));
    const r = await tok.as(m, p, b);
    const entries: any[] = store.history(null, 500).filter((h: any) => !before.has(h.id));
    return { ...r, entries };
  };
  return { db, store, app, owner, mkToken, added, hooks, pid, part, feat, feat2 };
}

test('token history: each change the planner does not log by itself leaves one plain sentence', async () => {
  const s = await setup();
  const drafts = await s.mkToken('drafts'); const admin = await s.mkToken('admin'); const full = await s.mkToken('full');
  const other = await s.mkToken('drafts', 'other');
  const gone = s.store.create({ kind: 'part', project_id: s.pid, data: { name: 'Gone' } }).id;
  const trash = s.store.remove(gone, false);
  const mine = (await s.owner('POST', `/api/entities/${s.pid}/comments`, { body: 'Please add search' })).json.id;

  const rows: [typeof drafts, string, string, unknown, string][] = [
    [full, 'DELETE', `/api/tokens/${other.id}`, undefined, 'Revoked an access token'],
    [admin, 'POST', '/api/reorder', { ids: [s.feat2, s.feat] }, 'Changed the order of items'],
    [drafts, 'POST', '/api/files', PNG, 'Uploaded a picture'],
    [admin, 'POST', '/api/ai/chat', { project_id: s.pid, message: 'Hello' }, 'Asked the Claude assistant'],
    [admin, 'DELETE', `/api/ai/chat/${s.pid}`, undefined, 'Cleared the Claude assistant chat'],
    [admin, 'DELETE', `/api/trash/${trash}`, undefined, 'Permanently deleted one item from the trash'],
    [admin, 'POST', '/api/experimental', { four_places: true }, 'Changed the experimental settings'],
    [admin, 'POST', `/api/comments/${mine}/mark`, { state: 'working' }, 'Marked one of your Chat messages as being worked on or done'],
    [admin, 'POST', `/api/projects/${s.pid}/team-report`, { generated_at: '2026-01-31T15:00:00Z', roles: [], tasks: [], feed: [], standup: '', scorecard: [], needs_you: [] }, 'Received an AI team report'],
    [full, 'POST', '/api/auth/change-password', { current: PW, next: 'another long password' }, 'Changed the password'],
  ];
  for (const [tok, m, p, b, words] of rows) {
    const r = await s.added(tok, m, p, b);
    assert.ok(r.status < 400, `${m} ${p} -> ${r.status} ${r.text}`);
    assert.deepEqual(r.entries.map((h) => [h.summary, h.via, h.actor]), [[words, `${tok.name} (${tok.scope} token)`, 'Claude Code']], `${m} ${p}`);
  }
});

test('token history: no write route a token may call leaves a raw web address', async () => {
  const s = await setup();
  const drafts = await s.mkToken('drafts'); const mgr = await s.mkToken('manager'); const admin = await s.mkToken('admin'); const full = await s.mkToken('full');
  const tried = new Set<string>();
  const write = async (tok: typeof drafts, route: string, path: string, b?: unknown) => {
    const m = route.split(' ')[0];
    const r = await s.added(tok, m, path, b);
    assert.ok(r.status < 400, `${m} ${path} -> ${r.status} ${r.text}`);
    for (const h of r.entries) plain(h.summary);
    tried.add(route);
    return r;
  };
  const one = async (...args: Parameters<typeof write>) => {
    const r = await write(...args);
    assert.equal(r.entries.length, 1, `${args[1]}: ${r.entries.map((h) => h.summary).join(' | ')}`);
    return r;
  };

  await one(drafts, 'POST /api/entities', '/api/entities', { kind: 'feature', project_id: s.pid, data: { name: 'New' } });
  await one(drafts, 'PATCH /api/entities/:id', `/api/entities/${s.feat}`, { data: { problem: 'why' } });
  const link = (await one(drafts, 'POST /api/links', '/api/links', { project_id: s.pid, from_id: s.feat, to_id: s.feat2, type: 'related' })).json.id;
  await write(drafts, 'POST /api/bulk', '/api/bulk', { project_id: s.pid, parts: [{ name: 'Imported' }] });
  await write(drafts, 'POST /api/bulk', '/api/bulk', { project_id: s.pid, parts: [{ name: 'Preview only' }], dry_run: true });
  await write(mgr, 'POST /api/entities/:id/status', `/api/entities/${s.part}/status`, { status: 'In development', note: 'branch open' });
  const comment = (await one(mgr, 'POST /api/entities/:id/comments', `/api/entities/${s.part}/comments`, { body: 'hello' })).json.id;
  assert.equal((await s.owner('POST', '/api/experimental', { comment_edit: true })).status, 200);
  await one(mgr, 'PATCH /api/comments/:id', `/api/comments/${comment}`, { body: 'hello again' });
  const removed = (await write(mgr, 'DELETE /api/entities/:id', `/api/entities/${s.part}?reason=duplicate`)).json.trash_id;
  await write(mgr, 'POST /api/trash/:id/restore', `/api/trash/${removed}/restore`, {});
  await one(admin, 'DELETE /api/comments/:id', `/api/comments/${comment}`);
  await one(admin, 'POST /api/links/:id/confirm', `/api/links/${link}/confirm`, {});
  await one(admin, 'DELETE /api/links/:id', `/api/links/${link}`);
  await one(admin, 'POST /api/entities/:id/approve', `/api/entities/${s.feat}/approve`, {});
  assert.equal((await s.owner('PATCH', `/api/entities/${s.feat}`, { data: { problem: 'another reason' } })).status, 200);
  await one(admin, 'POST /api/entities/:id/turn-down-edit', `/api/entities/${s.feat}/turn-down-edit`, {});
  await write(admin, 'POST /api/projects/:id/approve-many', `/api/projects/${s.pid}/approve-many`, { ids: [s.feat2] });
  await write(admin, 'POST /api/import', '/api/import', s.store.export(s.pid));
  await one(admin, 'POST /api/trash/empty', '/api/trash/empty', {});
  await write(admin, 'DELETE /api/trash/:id', '/api/trash/nothing-here');
  await write(admin, 'POST /api/reorder', '/api/reorder', { ids: [s.feat2, s.feat] });
  await write(drafts, 'POST /api/files', '/api/files', PNG);
  await one(admin, 'POST /api/ai/settings', '/api/ai/settings', { model: 'claude-opus-5-5' });
  await one(admin, 'POST /api/experimental', '/api/experimental', { team_page: true });
  await write(admin, 'POST /api/ai/chat', '/api/ai/chat', { project_id: s.pid, message: 'Hello' });
  await write(admin, 'DELETE /api/ai/chat/:pid', `/api/ai/chat/${s.pid}`);
  await write(admin, 'POST /api/ai/suggest-links', '/api/ai/suggest-links', { project_id: s.pid });
  await one(admin, 'POST /api/ai/accept-feature', '/api/ai/accept-feature', { project_id: s.pid, data: { name: 'Proposed' } });
  const mine = (await s.owner('POST', `/api/entities/${s.pid}/comments`, { body: 'Please add search' })).json.id;
  await one(admin, 'POST /api/comments/:id/mark', `/api/comments/${mine}/mark`, { state: 'done' });
  await one(admin, 'POST /api/projects/:id/team-report', `/api/projects/${s.pid}/team-report`, { generated_at: '2026-01-31T15:00:00Z', roles: [], tasks: [], feed: [], standup: '', scorecard: [], needs_you: [] });
  await write(admin, 'POST /api/projects/:id/loop-usage', `/api/projects/${s.pid}/loop-usage`, { generated_at: '2026-01-31T15:00:00Z' });
  assert.equal((await s.owner('POST', '/api/experimental', { team_live: true })).status, 200);
  await write(admin, 'POST /api/projects/:id/team-activity', `/api/projects/${s.pid}/team-activity`, { generated_at: '2026-01-31T15:00:00Z' });
  const child = (await one(full, 'POST /api/tokens', '/api/tokens', { name: 'child', scope: 'drafts' })).json.id;
  await one(full, 'DELETE /api/tokens/:id', `/api/tokens/${child}`);
  await one(full, 'POST /api/auth/change-password', '/api/auth/change-password', { current: PW, next: 'another long password' });

  for (const h of s.store.history(null, 500) as any[]) plain(h.summary);

  // Bringing a project back from a daily safety copy refuses every token, so it writes no history for one.
  for (const tok of [admin, full]) {
    const r = await s.added(tok, 'POST', '/api/daily-copies/kaiju-2026-01-01.db/restore', { project_id: s.pid });
    assert.equal(r.status, 403);
    assert.deepEqual(r.entries, []);
  }
  // Removing old copies (Room on your planner) refuses every token too, so it writes no history for one.
  for (const tok of [admin, full]) {
    const r = await s.added(tok, 'POST', '/api/old-copies/remove', { names: [] });
    assert.equal(r.status, 403);
    assert.deepEqual(r.entries, []);
  }
  tried.add('POST /api/old-copies/remove');

  // A route added later must be tried above too. Login and logout take no token; chat/seen, answer and the safety-copy restore refuse every token.
  const noToken = ['POST /api/auth/login', 'POST /api/auth/logout', 'POST /api/projects/:id/chat/seen', 'POST /api/entities/:id/answer', 'POST /api/daily-copies/:name/restore'];
  const routes = s.app.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method)).map((r) => `${r.method} ${r.path}`);
  assert.deepEqual([...new Set(routes)].filter((r) => !tried.has(r) && !noToken.includes(r)), []);
});

test('token history: a refused request and a build loop usage report add no line', async () => {
  const s = await setup();
  const drafts = await s.mkToken('drafts'); const admin = await s.mkToken('admin');
  const refused: [typeof drafts, string, string, unknown, number][] = [
    [drafts, 'POST', '/api/reorder', { ids: [s.feat] }, 403],
    [admin, 'POST', '/api/reorder', { ids: ['nothing-here'] }, 400],
    [admin, 'POST', '/api/ai/chat', { project_id: s.pid, message: '' }, 400],
    [admin, 'POST', `/api/projects/${s.pid}/chat/seen`, {}, 403],
  ];
  for (const [tok, m, p, b, status] of refused) {
    const r = await s.added(tok, m, p, b);
    assert.equal(r.status, status, `${m} ${p} -> ${r.text}`);
    assert.deepEqual(r.entries, [], `${m} ${p}`);
  }
  const usage = await s.added(admin, 'POST', `/api/projects/${s.pid}/loop-usage`, { generated_at: '2026-01-31T15:00:00Z' });
  assert.equal(usage.status, 200, usage.text);
  assert.deepEqual(usage.entries, []);
});

test('token history: suggesting relationships adds no line, even when another request writes while Claude answers', async () => {
  const s = await setup();
  const admin = await s.mkToken('admin'); const drafts = await s.mkToken('drafts');
  let others = 0;
  s.hooks.whileClaudeThinks = async () => { // a read is enough: verifying its token writes "last used"
    others++;
    assert.equal((await drafts.as('GET', '/api/whoami')).status, 200);
  };
  const r = await s.added(admin, 'POST', '/api/ai/suggest-links', { project_id: s.pid });
  assert.equal(r.status, 200, r.text);
  assert.equal(others, 1);
  assert.deepEqual(r.entries, []);
});

test('token history: a line the planner has no sentence for is still not a web address', async () => {
  const s = await setup();
  const drafts = await s.mkToken('drafts');
  // A preview saves nothing and has no sentence. Another write while its body is still arriving counts as its own.
  let others = 0;
  const body = new ReadableStream({
    pull(c) {
      others++;
      s.store.create({ kind: 'part', project_id: s.pid, data: { name: 'Meanwhile' } });
      c.enqueue(new TextEncoder().encode(JSON.stringify({ project_id: s.pid, parts: [], dry_run: true })));
      c.close();
    },
  }, { highWaterMark: 0 });
  const r = await s.app.request('/api/bulk', { method: 'POST', body, duplex: 'half', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', authorization: `Bearer ${drafts.token}` } } as RequestInit);
  assert.equal(r.status, 200, await r.text());
  assert.equal(others, 1);
  for (const h of s.store.history(null, 500) as any[]) assert.doesNotMatch(h.summary, RAW);
});
