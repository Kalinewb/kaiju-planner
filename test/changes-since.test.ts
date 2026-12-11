// kaiju_changes_since: what changed in one project after a time, from the Change History (GET /api/projects/:id/history?since=).
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const PASSWORD = 'correct horse battery';
const AI_KEY = 'sk-ant-secret-key-1234567890';

async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PASSWORD);
  const tokens = new ApiTokens(db);
  const requests: string[] = [];
  const app = createApp({ store, auth });
  const server = serve({ fetch: (req, env) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return app.fetch(req, env); }, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = (token: string) => {
    const { call: rpc, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
    t.after(() => { kill(); });
    return { rpc, tool: async (name: string, args: unknown) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: !!r.result.isError, text: r.result.content[0].text as string }; } };
  };
  const get = (token: string, path: string) => fetch(`${url}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { db, store, tokens, requests, connect, get };
}

/** Writes a history line at a fixed time, so the tests do not depend on the clock. */
function line(store: Store, project: string, at: string, summary: string, extra: { entity?: string; kind?: string; action?: string; actor?: string } = {}) {
  store.log(project, extra.entity ?? null, extra.kind ?? null, extra.action ?? 'edited', summary, extra.actor ?? 'You', { old: 1 }, { new: 2 });
  store.db.prepare('UPDATE history SET at = ? WHERE rowid = (SELECT max(rowid) FROM history)').run(at);
}

/** The lines written so far (a project's creation) get a time long ago, so only the lines a test writes are after its time. */
const longAgo = (store: Store) => { store.db.prepare('UPDATE history SET at = ?').run('2026-01-01T00:00:00.000Z'); };

/** A project with a feature created long ago, then one status change, one edit by a token and one comment later. */
function fill(store: Store) {
  const project = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const feature = store.create({ kind: 'feature', project_id: project, data: { name: 'Search' } }).id;
  store.db.prepare('UPDATE history SET at = ?').run('2026-11-01T08:00:00.000Z');
  line(store, project, '2026-11-30T22:41:00.000Z', 'Feature "Search": Proposed → Approved', { entity: feature, kind: 'feature', action: 'status', actor: 'You' });
  line(store, project, '2026-12-01T09:15:00.000Z', 'Edited feature "Search": Description', { entity: feature, kind: 'feature', actor: 'Claude Code' });
  line(store, project, '2026-12-02T10:00:00.000Z', 'You commented on feature "Search"', { entity: feature, kind: 'feature', action: 'commented' });
  return { project, feature };
}

test('changes since: the tool is listed with project_id and since, and reading it asks the planner nothing', async (t) => {
  const { connect, requests } = await planner(t);
  const { tools } = (await connect('kpt_unused').rpc('tools/list')).result;
  const one = tools.find((x: any) => x.name === 'kaiju_changes_since');
  assert.deepEqual(one.inputSchema.required, ['project_id', 'since']);
  assert.deepEqual(Object.keys(one.inputSchema.properties), ['project_id', 'since']);
  assert.match(one.description, /Read-only/);
  assert.match(one.description, /Any token/);
  for (const name of ['kaiju_read_chat', 'kaiju_list_items', 'kaiju_get_item']) assert.ok(tools.some((x: any) => x.name === name), name);
  assert.deepEqual(requests, []);
});

test('changes since: lists the changes after the time, oldest first, with item id, kind, name, what changed, who and when', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const r = await connect(tokens.create('loop', 'drafts').token).tool('kaiju_changes_since', { project_id: p.project, since: '2026-11-30T22:40:00Z' });
  assert.ok(!r.err, r.text);
  const out = JSON.parse(r.text);
  assert.deepEqual(out.changes.map((c: any) => c.what), ['Feature "Search": Proposed → Approved', 'Edited feature "Search": Description', 'You commented on feature "Search"']);
  assert.deepEqual(out.changes[1], { when: '2026-12-01 09:15', who: 'Claude Code', item_id: p.feature, kind: 'feature', name: 'Search', action: 'edited', what: 'Edited feature "Search": Description' });
  assert.equal(out.shown, 3);
  assert.equal(out.more, undefined);
  assert.doesNotMatch(r.text, /"before"|"after"|"old"|"new"/, 'old and new copies of records are left out');
  // Only what came after the time: the creation line is older, and "after" is strict.
  const later = JSON.parse((await connect(tokens.create('loop2', 'drafts').token).tool('kaiju_changes_since', { project_id: p.project, since: '2026-11-30T22:41:00Z' })).text);
  assert.deepEqual(later.changes.map((c: any) => c.action), ['edited', 'commented']);
});

test('changes since: a time with nothing after it gets one short sentence', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const r = await connect(tokens.create('loop', 'drafts').token).tool('kaiju_changes_since', { project_id: p.project, since: '2027-01-01T00:00:00Z' });
  assert.ok(!r.err, r.text);
  assert.equal(r.text, 'Nothing changed in this project since 2027-01-01 00:00 UTC.');
});

test('changes since: an id that is not a project is told so, and is not read as "nothing changed"', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const tool = connect(tokens.create('loop', 'drafts').token).tool;
  for (const id of ['no-such-project', p.feature]) {
    const r = await tool('kaiju_changes_since', { project_id: id, since: '2020-01-01T00:00:00Z' });
    // The feature has history, but the route is the project's: its lines are not under the feature's id.
    assert.ok(r.err, id);
    assert.match(r.text, new RegExp(`^There is no project with the id "${id}"\\. kaiju_list_projects shows the ids`));
  }
  const missing = await tool('kaiju_changes_since', { since: '2020-01-01T00:00:00Z' });
  assert.ok(missing.err);
  assert.match(missing.text, /^Give the "project_id" of the project\./);
});

test('changes since: only the asked project is listed', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  longAgo(store);
  line(store, other, '2026-12-03T10:00:00.000Z', 'Created feature "Secret plan"', { action: 'created' });
  const tool = connect(tokens.create('loop', 'drafts').token).tool;
  const mine = await tool('kaiju_changes_since', { project_id: p.project, since: '2026-01-01T00:00:00Z' });
  assert.doesNotMatch(mine.text, /Secret plan/);
  const theirs = JSON.parse((await tool('kaiju_changes_since', { project_id: other, since: '2026-12-03T00:00:00Z' })).text);
  assert.deepEqual(theirs.changes.map((c: any) => c.name), ['Secret plan']);
});

test('changes since: a token of every power level can read, and the route answers it', async (t) => {
  const { store, tokens, connect, get } = await planner(t);
  const p = fill(store);
  for (const scope of TOKEN_SCOPES) {
    const { token } = tokens.create(scope, scope);
    const r = await connect(token).tool('kaiju_changes_since', { project_id: p.project, since: '2026-11-30T22:40:00Z' });
    assert.ok(!r.err, `${scope}: ${r.text}`);
    assert.equal(JSON.parse(r.text).shown, 3, scope);
    const res = await get(token, `/api/projects/${p.project}/history?since=2026-11-30T22:40:00Z`);
    assert.equal(res.status, 200, scope);
    assert.equal(((await res.json()) as unknown[]).length, 3, scope);
  }
});

test('changes since: a time that is not a date is a plain 400 on the route and a plain refusal in the tool, and nothing is read', async (t) => {
  const { store, tokens, connect, get, requests } = await planner(t);
  const p = fill(store);
  const { token } = tokens.create('loop', 'drafts');
  for (const bad of ['yesterday', '', 'not-a-time', '2026-13-45', '12345', 'x'.repeat(200)]) {
    const res = await get(token, `/api/projects/${p.project}/history?since=${encodeURIComponent(bad)}`);
    assert.equal(res.status, 400, JSON.stringify(bad));
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /^The time after "since" is not a date and time\. Write it like 2026-11-30T22:40:00Z, or leave "since" out/);
    assert.doesNotMatch(body.error, /Invalid|RangeError|at \S+\.ts/);
  }
  const before = requests.length;
  const tool = connect(token).tool;
  for (const bad of ['yesterday', '', '2026-13-45', undefined]) {
    const r = await tool('kaiju_changes_since', { project_id: p.project, since: bad });
    assert.ok(r.err, String(bad));
    assert.match(r.text, /^"since" must be a date and time, for example 2026-11-30T22:40:00Z\. Nothing was read\.$/);
  }
  assert.equal(requests.length, before, 'a bad time never reaches the planner');
});

test('changes since: at most 50 come back, and the answer says how to carry on without skipping or repeating one', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const project = store.create({ kind: 'project', data: { name: 'P' } }).id;
  longAgo(store);
  for (let i = 0; i < 60; i++) line(store, project, `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`, `Edited feature "F${i}": Description`, { kind: 'feature', entity: `id-${i}` });
  const tool = connect(tokens.create('loop', 'drafts').token).tool;
  const first = JSON.parse((await tool('kaiju_changes_since', { project_id: project, since: '2026-12-01T00:00:00Z' })).text);
  assert.equal(first.shown, 50);
  assert.equal(first.changes.length, 50);
  assert.equal(first.more, true);
  assert.match(first.note, /^More changes follow\. To read them, ask again with since "2026-12-01T10:49:00\.000Z"\.$/);
  const rest = JSON.parse((await tool('kaiju_changes_since', { project_id: project, since: '2026-12-01T10:49:00.000Z' })).text);
  assert.deepEqual(rest.changes.map((c: any) => c.name), Array.from({ length: 10 }, (_, i) => `F${50 + i}`));
  assert.equal(rest.more, undefined);
});

test('changes since: changes that share a time are not skipped when the list is cut', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const project = store.create({ kind: 'project', data: { name: 'P' } }).id;
  longAgo(store);
  for (let i = 0; i < 49; i++) line(store, project, `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`, `Edited feature "F${i}": Description`);
  for (let i = 49; i < 52; i++) line(store, project, '2026-12-01T11:00:00.000Z', `Edited feature "F${i}": Description`);
  const first = JSON.parse((await connect(tokens.create('loop', 'drafts').token).tool('kaiju_changes_since', { project_id: project, since: '2026-12-01T00:00:00Z' })).text);
  assert.equal(first.shown, 49, 'the 50th shares its time with the 51st, so both wait for the next read');
  assert.match(first.note, /since "2026-12-01T10:48:00\.000Z"/);
});

test('changes since: no token, password or AI key appears in the answer', async (t) => {
  const { db, store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { token: other } = tokens.create('other loop', 'full');
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_key', ?)").run(AI_KEY);
  store.log(null, null, null, 'token', 'Made an access token', 'Claude Code'); // no project: never in a project's answer
  const { token } = tokens.create('reader', 'drafts');
  const r = await connect(token).tool('kaiju_changes_since', { project_id: p.project, since: '2020-01-01T00:00:00Z' });
  assert.ok(!r.err, r.text);
  for (const secret of [token, other, PASSWORD, AI_KEY, 'sk-ant']) assert.ok(!r.text.includes(secret), `no ${secret.slice(0, 8)}…`);
  assert.doesNotMatch(r.text, /access token/);
});

test('changes since: the history route answers as before without "since" (newest first, with copies) and still pages by offset', async (t) => {
  const { store, tokens, get } = await planner(t);
  const p = fill(store);
  const { token } = tokens.create('loop', 'drafts');
  const all = (await (await get(token, `/api/projects/${p.project}/history`)).json()) as any[];
  assert.equal(all[0].summary, 'You commented on feature "Search"', 'newest first');
  assert.ok('before' in all[0] && 'after' in all[0]);
  const noCopies = (await (await get(token, `/api/projects/${p.project}/history?changes=0`)).json()) as any[];
  assert.ok(!('before' in noCopies[0]));
  const paged = (await (await get(token, `/api/projects/${p.project}/history?offset=1`)).json()) as any[];
  assert.equal(paged[0].summary, all[1].summary);
  const since = (await (await get(token, `/api/projects/${p.project}/history?since=2026-11-30T22:40:00Z&offset=1`)).json()) as any[];
  assert.deepEqual(since.map((h) => h.summary), ['Edited feature "Search": Description', 'You commented on feature "Search"'], 'since lists oldest first and offset skips from there');
});
