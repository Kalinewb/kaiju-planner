// "Let assistants correct their own comments" (experimental, off by default): an access token may correct a comment
// it wrote itself, never the owner's, another token's or one from before comments kept their token. The earlier text
// stays in the Change History and the app marks the comment as edited.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter, tokenMay, scopeNeeded, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { experimentalSettings } from '../server/experimental.ts';
import { FIXTURES } from './schema-fixtures.ts';
import { FakeNode } from './fake-page.ts';
import { mcpClient } from './mcp-client.ts';

const PW = 'correct horse battery';
const OFF = /^Correcting comments is turned off in this planner, so nothing was changed\. The owner can turn it on in the app: Settings, Experimental, "Let assistants correct their own comments"\. Until then, add a new comment with the correction\.$/;
const NO_TOKEN = /^This comment cannot be corrected, so nothing was changed\. It was written by the owner, or before the planner kept track of which access token wrote each comment\. Add a new comment with the correction instead\.$/;
const NOT_YOURS = /^This comment was written with a different access token, and a token can correct only the comments it wrote itself, so nothing was changed\. Add a new comment with the correction instead\.$/;
const OWNER = /^Only an assistant can correct a comment, and only one it wrote itself, so nothing was changed\. To change your own comment, delete it and add a new one\.$/;

type Call = (m: string, p: string, b?: unknown) => Promise<{ status: number; json: any; text: string }>;

function setup(db: DatabaseSync = openDb(':memory:')) {
  const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null, text: t };
  };
  let cookie = '';
  const owner: Call = async (m, p, b) => {
    if (!cookie) cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!;
    return call(m, p, b, { cookie });
  };
  const tokens = new ApiTokens(db);
  const mkToken = (scope: string, name = `${scope} token`): Call & { id: string } => {
    const { id, token } = tokens.create(name, scope);
    return Object.assign(((m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` })) as Call, { id });
  };
  const turnOn = async () => assert.equal((await owner('POST', '/api/experimental', { comment_edit: true })).status, 200);
  const row = (id: string) => ({ ...(db.prepare('SELECT * FROM comments WHERE id = ?').get(id) as Record<string, unknown>) });
  const history = () => store.history(null, 500) as any[];
  return { db, store, owner, mkToken, turnOn, row, history };
}

function project(s: ReturnType<typeof setup>) {
  const pid = s.store.create({ kind: 'project', data: { name: 'Recipe box' } }).id;
  const part = s.store.create({ kind: 'part', project_id: pid, data: { name: 'Search' } }).id;
  return { pid, part };
}

// ---------- the permission list in server/auth.ts, for every power level ----------

test('tokenMay: correcting a comment is refused to drafts and allowed to manager, admin and full', () => {
  assert.equal(tokenMay('drafts', 'PATCH', '/api/comments/c1'), false);
  assert.equal(tokenMay('manager', 'PATCH', '/api/comments/c1'), true);
  assert.equal(tokenMay('admin', 'PATCH', '/api/comments/c1'), true);
  assert.equal(tokenMay('full', 'PATCH', '/api/comments/c1'), true);
  // An unknown level gets drafts powers, as always.
  assert.equal(tokenMay('root', 'PATCH', '/api/comments/c1'), false);
});

test('scopeNeeded: correcting a comment needs a manager token', () => {
  assert.equal(scopeNeeded('PATCH', '/api/comments/c1'), 'manager');
});

test('tokenMay: the new manager line opens nothing else about comments', () => {
  for (const scope of ['drafts', 'manager']) {
    assert.equal(tokenMay(scope, 'DELETE', '/api/comments/c1'), false, `${scope}: delete a comment`);
    assert.equal(tokenMay(scope, 'POST', '/api/comments/c1/mark'), false, `${scope}: mark a message`);
    assert.equal(tokenMay(scope, 'PATCH', '/api/comments/c1/mark'), false, `${scope}: a longer path`);
    assert.equal(tokenMay(scope, 'PATCH', '/api/comments/'), false, `${scope}: no comment id`);
    assert.equal(tokenMay(scope, 'PUT', '/api/comments/c1'), false, `${scope}: another method`);
    assert.equal(tokenMay(scope, 'POST', '/api/comments/c1'), false, `${scope}: another method`);
  }
  assert.equal(scopeNeeded('DELETE', '/api/comments/c1'), 'admin');
  assert.equal(scopeNeeded('POST', '/api/comments/c1/mark'), 'admin');
});

// ---------- the setting ----------

test('the setting is off by default, and while it is off every token and the owner get a plain 403', async () => {
  const s = setup(); const { part } = project(s);
  assert.equal(experimentalSettings(s.db).comment_edit, false);
  for (const scope of TOKEN_SCOPES) {
    const tok = s.mkToken(scope);
    const id = scope === 'drafts' ? s.store.addComment(part, 'Owner text').id : (await tok('POST', `/api/entities/${part}/comments`, { body: 'Frist try' })).json.id;
    const r = await tok('PATCH', `/api/comments/${id}`, { body: 'First try' });
    assert.equal(r.status, 403, `${scope}: ${r.text}`);
    if (scope === 'drafts') assert.equal(r.json.needs_scope, 'manager'); // drafts is stopped before the route
    else { assert.match(r.json.error, OFF); assert.equal(r.json.code, 'off'); }
    assert.notEqual(s.row(id).body, 'First try');
    assert.equal(s.row(id).edited_at, null);
  }
  const mine = s.store.addComment(part, 'Mine');
  const r = await s.owner('PATCH', `/api/comments/${mine.id}`, { body: 'Changed' });
  assert.equal(r.status, 403); assert.match(r.json.error, OFF);
  assert.ok(!s.history().some((h) => h.action === 'comment edited'));
});

test('the setting can be turned on and off again; off refuses a token that could correct a moment before', async () => {
  const s = setup(); const { part } = project(s);
  const mgr = s.mkToken('manager');
  const id = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'one' })).json.id;
  await s.turnOn();
  assert.equal((await mgr('PATCH', `/api/comments/${id}`, { body: 'two' })).status, 200);
  assert.equal((await s.owner('POST', '/api/experimental', { comment_edit: false })).json.comment_edit, false);
  const r = await mgr('PATCH', `/api/comments/${id}`, { body: 'three' });
  assert.equal(r.status, 403); assert.match(r.json.error, OFF);
  assert.equal(s.row(id).body, 'two');
});

// ---------- every power level, with the setting on ----------

test('a drafts token cannot correct a comment, even with the setting on', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const drafts = s.mkToken('drafts');
  // A drafts token cannot comment at all, so its "own" comment is put there the way a token's would be.
  const id = s.store.addComment(part, 'Somebody wrote this');
  s.db.prepare('UPDATE comments SET token_id = ? WHERE id = ?').run(drafts.id, id.id);
  const r = await drafts('PATCH', `/api/comments/${id.id}`, { body: 'Changed' });
  assert.equal(r.status, 403);
  assert.equal(r.json.needs_scope, 'manager'); assert.equal(r.json.token_scope, 'drafts');
  assert.match(r.json.error, /needs "manager"/);
  assert.equal(s.row(id.id).body, 'Somebody wrote this');
});

for (const scope of ['manager', 'admin', 'full']) {
  test(`a ${scope} token corrects its own comment; the earlier text stays in the Change History`, async () => {
    const s = setup(); const { pid, part } = project(s);
    await s.turnOn();
    const tok = s.mkToken(scope, 'Laptop');
    const added = (await tok('POST', `/api/entities/${part}/comments`, { body: 'Search is done in 2.1' })).json;
    assert.equal(s.row(added.id).token_id, tok.id, 'the token id is kept on the comment');
    const r = await tok('PATCH', `/api/comments/${added.id}`, { body: '  Search is done in 2.2  ' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.body, 'Search is done in 2.2');
    assert.equal(r.json.at, added.at, 'the comment keeps its place');
    assert.equal(typeof r.json.edited_at, 'string');
    assert.equal(r.json.token_id, undefined, 'the token id is never shown');
    assert.equal(s.row(added.id).body, 'Search is done in 2.2');
    assert.equal(s.row(added.id).token_id, tok.id);
    const shown = (await s.owner('GET', `/api/entities/${part}/comments`)).json;
    assert.deepEqual(shown.map((c: any) => [c.body, !!c.edited_at, 'token_id' in c]), [['Search is done in 2.2', true, false]]);
    const h = (await s.owner('GET', `/api/projects/${pid}/history?changes=1`)).json.find((x: any) => x.action === 'comment edited');
    assert.ok(h, 'a history entry');
    assert.equal(h.summary, 'Claude Code corrected its comment on component "Search". Earlier text: "Search is done in 2.1"');
    assert.equal(h.actor, 'Claude Code');
    assert.equal(h.via, `Laptop (${scope} token)`);
    assert.deepEqual(h.before, { comment_id: added.id, body: 'Search is done in 2.1' });
    assert.deepEqual(h.after, { comment_id: added.id, body: 'Search is done in 2.2' });
    // Exactly one line, not an extra "Made a change with an access token".
    assert.equal(s.history().filter((x) => x.action === 'token').length, 0);
  });

  test(`a ${scope} token cannot correct the owner's comment or another token's comment`, async () => {
    const s = setup(); const { part } = project(s);
    await s.turnOn();
    const tok = s.mkToken(scope);
    const owners = (await s.owner('POST', `/api/entities/${part}/comments`, { body: 'Owner wrote this' })).json.id;
    assert.equal(s.row(owners).token_id, null, "the owner's comment has no token id");
    const r1 = await tok('PATCH', `/api/comments/${owners}`, { body: 'Changed' });
    assert.equal(r1.status, 403); assert.match(r1.json.error, NO_TOKEN);
    for (const otherScope of ['manager', 'admin', 'full']) {
      const other = s.mkToken(otherScope, `other ${otherScope}`);
      const theirs = (await other('POST', `/api/entities/${part}/comments`, { body: `Written by ${otherScope}` })).json.id;
      const r2 = await tok('PATCH', `/api/comments/${theirs}`, { body: 'Changed' });
      assert.equal(r2.status, 403, `${scope} on ${otherScope}'s comment`); assert.match(r2.json.error, NOT_YOURS);
      assert.equal(s.row(theirs).body, `Written by ${otherScope}`);
      assert.equal(s.row(theirs).edited_at, null);
    }
    assert.equal(s.row(owners).body, 'Owner wrote this');
    assert.ok(!s.history().some((h) => h.action === 'comment edited'));
  });
}

test('the owner, signed in, is refused even with the setting on, for their own comment and for a token\'s', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const mgr = s.mkToken('manager');
  const mine = (await s.owner('POST', `/api/entities/${part}/comments`, { body: 'Mine' })).json.id;
  const claudes = (await mgr('POST', `/api/entities/${part}/comments`, { body: "Claude's" })).json.id;
  for (const id of [mine, claudes]) {
    const r = await s.owner('PATCH', `/api/comments/${id}`, { body: 'Changed' });
    assert.equal(r.status, 403); assert.match(r.json.error, OWNER);
  }
  assert.equal(s.row(mine).body, 'Mine'); assert.equal(s.row(claudes).body, "Claude's");
});

test('a comment from before the token was kept can never be corrected, and the refusal says why', async () => {
  const f = FIXTURES.find((x) => x.commit === '8315a0f')!;
  const old = new DatabaseSync(':memory:');
  for (const sql of f.sql) old.exec(sql);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-comment-edit-'));
  const path = join(dir, 'kaiju.db');
  old.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`); old.close();
  const s = setup(openDb(path));
  try {
    await s.turnOn();
    assert.equal(s.row('c1').token_id, null);
    for (const scope of ['manager', 'admin', 'full']) {
      const r = await s.mkToken(scope)('PATCH', '/api/comments/c1', { body: 'Search should forgive typos and accents.' });
      assert.equal(r.status, 403); assert.match(r.json.error, NO_TOKEN);
    }
    assert.equal(s.row('c1').body, 'Search should forgive typos.');
  } finally { s.db.close(); rmSync(dir, { recursive: true, force: true }); }
});

// ---------- which comments carry a token id ----------

test('every comment a token adds keeps its id: the comment route and a status note; the owner\'s keep none', async () => {
  const s = setup(); const { part } = project(s);
  const mgr = s.mkToken('manager'); const admin = s.mkToken('admin');
  const viaRoute = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'Progress' })).json.id;
  assert.equal((await mgr('POST', `/api/entities/${part}/status`, { status: 'In development', note: 'branch is open' })).status, 200);
  assert.equal((await admin('POST', `/api/entities/${part}/status`, { status: 'Completed', note: 'merged as abc123' })).status, 200);
  const mine = (await s.owner('POST', `/api/entities/${part}/comments`, { body: 'Thanks' })).json.id;
  const rows = s.db.prepare('SELECT id, body, token_id FROM comments ORDER BY rowid').all() as any[];
  assert.deepEqual(rows.map((r) => [r.body.slice(0, 20), r.token_id]), [
    ['Progress', mgr.id],
    ['Status Not started →', mgr.id],
    ['Status In developmen', admin.id],
    ['Thanks', null],
  ]);
  assert.equal(rows[0].id, viaRoute); assert.equal(rows[3].id, mine);
});

test('the add-comment route takes no edit field: sending one adds a new comment and changes nothing else', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const mgr = s.mkToken('manager');
  const first = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'one' })).json.id;
  const r = await mgr('POST', `/api/entities/${part}/comments`, { body: 'two', edit: first, id: first });
  assert.equal(r.status, 201); assert.notEqual(r.json.id, first);
  assert.equal(s.row(first).body, 'one');
  assert.equal(s.store.comments(part).length, 2);
});

// ---------- what is sent ----------

test('the text is checked like a new comment, and an unknown comment says it was not found', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const mgr = s.mkToken('manager');
  const id = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'one' })).json.id;
  for (const [body, words] of [[undefined, /as text in "body"/], [42, /as text in "body"/], ['   ', /Write something first/], ['x'.repeat(4001), /at most 4000 characters/]] as const) {
    const r = await mgr('PATCH', `/api/comments/${id}`, body === undefined ? {} : { body });
    assert.equal(r.status, 400, String(body)); assert.match(r.json.error, words);
  }
  const bad = await mgr('PATCH', `/api/comments/${id}`);
  assert.equal(bad.status, 400);
  const gone = await mgr('PATCH', '/api/comments/no-such-comment', { body: 'two' });
  assert.equal(gone.status, 404); assert.match(gone.json.error, /That comment was not found\. It may have been removed\./);
  assert.equal(s.row(id).body, 'one'); assert.equal(s.row(id).edited_at, null);
  assert.ok(!s.history().some((h) => h.action === 'comment edited'));
});

test('sending the same text changes nothing and records nothing', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const mgr = s.mkToken('manager');
  const id = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'one' })).json.id;
  const r = await mgr('PATCH', `/api/comments/${id}`, { body: ' one ' });
  assert.equal(r.status, 200); assert.equal(r.json.body, 'one'); assert.equal(r.json.edited_at, undefined);
  assert.equal(s.row(id).edited_at, null);
  assert.ok(!s.history().some((h) => h.action === 'comment edited'));
});

test('a corrected comment that is removed and restored keeps its token, its text and its edited mark', async () => {
  const s = setup(); const { part } = project(s);
  await s.turnOn();
  const mgr = s.mkToken('manager'); const admin = s.mkToken('admin');
  const id = (await mgr('POST', `/api/entities/${part}/comments`, { body: 'one' })).json.id;
  await mgr('PATCH', `/api/comments/${id}`, { body: 'two' });
  const before = s.row(id);
  const trash = (await admin('DELETE', `/api/comments/${id}`)).json.trash_id;
  assert.equal((await mgr('POST', `/api/trash/${trash}/restore`, {})).status, 200);
  assert.deepEqual(s.row(id), before);
  // The whole record removed and restored, too.
  const removed = (await mgr('DELETE', `/api/entities/${part}?reason=duplicate`)).json.trash_id;
  await mgr('POST', `/api/trash/${removed}/restore`, {});
  assert.deepEqual(s.row(id), before);
  assert.equal((await mgr('PATCH', `/api/comments/${id}`, { body: 'three' })).status, 200);
  assert.equal((await admin('PATCH', `/api/comments/${id}`, { body: 'four' })).status, 403);
});

// ---------- the Claude Code connector ----------

async function connector(t: TestContext, scope: string) {
  const s = setup(); const { part } = project(s);
  const tok = s.mkToken(scope, 'Connector');
  const { token } = new ApiTokens(s.db).create('Connector 2', scope);
  const server = serve({ fetch: createApp({ store: s.store, auth: new Auth(s.db) }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call: rpc, kill } = mcpClient({ KAIJU_URL: url, KAIJU_TOKEN: token, KAIJU_CHECK: '' });
  t.after(() => { kill(); server.close(); });
  const tool = async (name: string, args: unknown) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: !!r.result.isError, text: r.result.content[0].text as string }; };
  return { ...s, part, tok, rpc, tool };
}

test('kaiju_correct_comment: listed with its arguments, the level it needs and the setting', async (t) => {
  const { rpc } = await connector(t, 'manager');
  const m = (await rpc('tools/list')).result.tools.find((x: any) => x.name === 'kaiju_correct_comment');
  assert.ok(m);
  assert.deepEqual(Object.keys(m.inputSchema.properties), ['comment_id', 'body']);
  assert.deepEqual(m.inputSchema.required, ['comment_id', 'body']);
  assert.match(m.description, /Needs a manager, admin or full token/);
  assert.match(m.description, /"Let assistants correct their own comments" \(Settings, Experimental\)/);
  assert.match(m.description, /Comments by the owner, by another token or from before/);
});

test('kaiju_correct_comment: says the setting is off when it is, and changes nothing', async (t) => {
  const { tool, part, row } = await connector(t, 'manager');
  const added = await tool('kaiju_add_comment', { id: part, body: 'Frist' });
  const id = JSON.parse(added.text).id;
  const r = await tool('kaiju_correct_comment', { comment_id: id, body: 'First' });
  assert.equal(r.err, true);
  assert.match(r.text, /Correcting comments is turned off in this planner/);
  assert.match(r.text, /Settings, Experimental, "Let assistants correct their own comments"/);
  assert.equal(row(id).body, 'Frist');
});

test('kaiju_correct_comment: corrects its own comment when on, and refuses another token\'s in plain words', async (t) => {
  const { tool, part, row, turnOn, tok } = await connector(t, 'manager');
  await turnOn();
  const id = JSON.parse((await tool('kaiju_add_comment', { id: part, body: 'Frist' })).text).id;
  const r = await tool('kaiju_correct_comment', { comment_id: id, body: 'First' });
  assert.equal(r.err, false, r.text);
  assert.equal(JSON.parse(r.text).body, 'First');
  assert.equal(row(id).body, 'First');
  const theirs = (await tok('POST', `/api/entities/${part}/comments`, { body: 'Not yours' })).json.id;
  const refused = await tool('kaiju_correct_comment', { comment_id: theirs, body: 'Mine now' });
  assert.equal(refused.err, true); assert.match(refused.text, /^This comment was written with a different access token, and a token can correct only the comments it wrote itself/);
  const none = await tool('kaiju_correct_comment', { comment_id: ' ', body: 'x' });
  assert.equal(none.err, true); assert.match(none.text, /Give "comment_id"/);
});

// ---------- in the app ----------

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

test('Settings: the switch says in plain words what it does, and is a 44 px tall row', async () => {
  const { CommentEditSwitch } = await import('../web/src/pages-misc.tsx' as string);
  const html = renderToStaticMarkup(createElement(CommentEditSwitch, { on: false, busy: false, onChange: () => {} }));
  assert.match(html, /<strong>Let assistants correct their own comments\.<\/strong> Claude Code can fix a comment it wrote itself\. The comment shows “edited”, and the earlier text stays in the Change History\. Your comments are never changed\./);
  assert.match(html, /role="switch"/);
  assert.match(html, /class="flex min-h-11 /);
  assert.doesNotMatch(html, /checked=""/);
  const source = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assert.match(source, /<CommentEditSwitch on=\{st\.data\.comment_edit\} busy=\{busy\} onChange=\{\(comment_edit\) => saveSwitch\(\{ comment_edit \}, 'Let assistants correct their own comments'\)\} \/>/);
});

test('Comments: a corrected comment shows "edited"; the others do not', async (t) => {
  const page: any = new FakeNode(9, '#document', null);
  page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
  page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
  page.querySelectorAll = () => [];
  (FakeNode.prototype as any).scrollIntoView = () => {};
  const saved = { document: (globalThis as any).document, window: (globalThis as any).window, fetch: globalThis.fetch };
  Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
  const rows = [
    { id: 'c1', entity_id: 'f1', author: 'You', body: 'Please add search', at: '2026-01-01T00:00:00.000Z' },
    { id: 'c2', entity_id: 'f1', author: 'Claude Code', body: 'Search is in 2.2', at: '2026-01-02T00:00:00.000Z', edited_at: '2026-01-02T01:00:00.000Z' },
  ];
  globalThis.fetch = (async () => new Response(JSON.stringify(rows))) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const { Comments } = await import('../web/src/comments.tsx' as string);
  const box = page.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); Object.assign(globalThis, saved); });
  await act(async () => root.render(createElement(Comments, { entityId: 'f1' })));
  const items = () => box.all().filter((n: any) => n.nodeName === 'LI');
  const end = Date.now() + 5000;
  while (items().length < 2) { assert.ok(Date.now() < end, 'the comments never showed'); await act(async () => new Promise<void>((done) => setImmediate(done))); }
  const [first, second] = items();
  assert.doesNotMatch(first.textContent, /edited/);
  assert.match(second.textContent, /· edited/);
  const mark = second.all().find((n: any) => n.nodeName === 'SPAN' && n.textContent === '· edited');
  assert.match(mark.attributes.title, /^Corrected .+\. The earlier text is in the Change History\.$/);
});

// ---------- Chat shows the same comments, so it shows the correction too ----------

const tick = () => new Promise<void>((done) => setTimeout(done, 5));

test('Chat: a corrected message carries "edited_at" and counts as unread again; the others do not', async () => {
  const s = setup(); const { pid } = project(s);
  assert.equal((await s.owner('POST', '/api/experimental', { chat: true, comment_edit: true })).status, 200);
  const tok = s.mkToken('manager', 'Laptop');
  const question = (await tok('POST', `/api/entities/${pid}/comments`, { body: 'Should search cover tags?' })).json;
  const other = (await tok('POST', `/api/entities/${pid}/comments`, { body: 'Search is in 2.2' })).json;
  await tick();
  assert.equal((await s.owner('POST', `/api/projects/${pid}/chat/seen`)).status, 200);
  await tick();
  let feed = (await s.owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.equal(feed.unread, 0, 'everything was seen');
  assert.ok(feed.entries.every((e: any) => !('edited_at' in e)), 'nothing is marked before a correction');
  assert.equal((await tok('PATCH', `/api/comments/${question.id}`, { body: 'Should search cover tags and notes?' })).status, 200);
  feed = (await s.owner('GET', `/api/projects/${pid}/chat`)).json;
  assert.equal(feed.unread, 1, 'the corrected message is unread again');
  const shown = feed.entries.filter((e: any) => e.type === 'comment').map((e: any) => [e.body, typeof e.edited_at, 'token_id' in e]);
  assert.deepEqual(shown, [['Should search cover tags and notes?', 'string', false], [other.body, 'undefined', false]]);
  // Once the owner looks again, it is read.
  await tick();
  assert.equal((await s.owner('POST', `/api/projects/${pid}/chat/seen`)).status, 200);
  assert.equal((await s.owner('GET', `/api/projects/${pid}/chat`)).json.unread, 0);
});

test('Chat: a corrected message on a decision is marked too', async () => {
  const s = setup(); const { pid } = project(s);
  assert.equal((await s.owner('POST', '/api/experimental', { chat: true, comment_edit: true })).status, 200);
  const d = s.store.create({ kind: 'decision', project_id: pid, data: { title: 'Search scope', question: 'What should search cover?' } }).id;
  const tok = s.mkToken('full');
  const c = (await tok('POST', `/api/entities/${d}/comments`, { body: 'Tags only for now' })).json;
  assert.equal((await tok('PATCH', `/api/comments/${c.id}`, { body: 'Tags and notes for now' })).status, 200);
  const e = (await s.owner('GET', `/api/projects/${pid}/chat`)).json.entries.find((x: any) => x.type === 'comment');
  assert.equal(e.body, 'Tags and notes for now');
  assert.equal(e.decision_id, d);
  assert.equal(typeof e.edited_at, 'string');
});

test('Chat: a corrected message shows "edited" with its date and where the earlier text is; the others do not', async () => {
  const { Bubble } = await import('../web/src/chat.tsx' as string);
  const base = { type: 'comment', author: 'Claude Code', body: 'Search is in 2.2', at: '2026-01-02T00:00:00.000Z' };
  const plain = renderToStaticMarkup(createElement(Bubble, { entry: base }));
  assert.doesNotMatch(plain, /edited/);
  const edited = renderToStaticMarkup(createElement(Bubble, { entry: { ...base, edited_at: '2026-01-02T01:00:00.000Z' } }));
  assert.match(edited, /<span class="text-xs text-muted"> · edited [^<]+\. The earlier text is in the Change History\.<\/span>/);
});
