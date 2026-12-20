// kaiju_list_items: the short list of a project's features, tasks and phases with their ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

// Every tool the connector had before this one. Claude Code sessions and build loops call them by name.
const EARLIER_TOOLS = [
  'kaiju_get_schema', 'kaiju_list_projects', 'kaiju_get_project', 'kaiju_bulk_import', 'kaiju_add_item', 'kaiju_update_item',
  'kaiju_suggest_link', 'kaiju_set_status', 'kaiju_add_comment', 'kaiju_get_comments', 'kaiju_delete_item', 'kaiju_list_trash',
  'kaiju_restore', 'kaiju_import_documents', 'kaiju_upload_screenshots', 'kaiju_send_team_report', 'kaiju_get_design',
  'kaiju_list_issues', 'kaiju_get_issue', 'kaiju_issues_brief', 'kaiju_whoami', 'kaiju_needs_you', 'kaiju_approve',
  'kaiju_approve_many', 'kaiju_close_issue', 'kaiju_confirm_link', 'kaiju_assistant_settings', 'kaiju_get_brief',
];

/** A planner that notes every request it gets, and a way to start a connector against it with any token. */
async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const app = createApp({ store, auth });
  const requests: string[] = [];
  const server = serve({ fetch: (req, env) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return app.fetch(req, env); }, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = (token: string) => {
    const { call: rpc, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
    t.after(() => { kill(); });
    const tool = async (name: string, args: unknown) => {
      const r = await rpc('tools/call', { name, arguments: args });
      return { err: !!r.result.isError, text: r.result.content[0].text as string };
    };
    const list = async (args: unknown) => { const r = await tool('kaiju_list_items', args); assert.ok(!r.err, r.text); return JSON.parse(r.text) as any[]; };
    return { rpc, tool, list };
  };
  return { store, tokens, requests, connect };
}

/** A project with something of each kind, plus records the list must leave out. */
function fill(store: Store) {
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const part = add('part', { name: 'Core' });
  const feature = add('feature', { name: 'Search', part_id: part });
  const loose = add('feature', { name: 'Export' });
  store.approve(feature);
  const phase = add('phase', { name: 'First release', part_id: part });
  const task = add('task', { name: 'Index names', feature_id: feature, part_id: part, phase_id: phase });
  const partTask = add('task', { name: 'Tidy up', part_id: part });
  const looseTask = add('task', { name: 'Write notes' });
  add('issue', { name: 'Crash', problem: 'It crashes.' });
  add('decision', { name: 'Which database' });
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  store.create({ kind: 'feature', project_id: other, data: { name: 'Elsewhere' } });
  return { pid, part, feature, loose, phase, task, partTask, looseTask };
}

test('MCP list items: the tool is listed with its arguments, and every earlier tool is still there', async (t) => {
  const { connect, requests } = await planner(t);
  const { tools } = (await connect('kpt_unused').rpc('tools/list')).result;
  const names = tools.map((x: any) => x.name);
  for (const name of EARLIER_TOOLS) assert.ok(names.includes(name), name);
  assert.equal(new Set(names).size, names.length, 'no name twice');
  const tool = tools.find((x: any) => x.name === 'kaiju_list_items');
  assert.deepEqual(tool.inputSchema.required, ['project_id']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['project_id', 'kind', 'status', 'feature_id', 'unfinished']);
  assert.deepEqual(tool.inputSchema.properties.kind.enum, ['feature', 'task', 'phase', 'part', 'decision']);
  assert.match(tool.description, /parent_kind/);
  assert.match(tool.description, /kind "part"/);
  assert.match(tool.description, /Read-only/);
  assert.deepEqual(requests, []);
});

test('MCP list items: one short row per feature, task and phase of that project, from the project read only', async (t) => {
  const { store, tokens, connect, requests } = await planner(t);
  const p = fill(store);
  const rows = await connect(tokens.create('loop', 'drafts').token).list({ project_id: p.pid });
  const row = (id: string, kind: string, name: string, approved: boolean, parent: string | null, parent_kind: string | null) => ({ id, kind, name, status: store.get(id).status, approved, parent, parent_kind });
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual([...rows].sort(byId), [
    row(p.feature, 'feature', 'Search', true, p.part, 'component'),
    row(p.loose, 'feature', 'Export', false, null, null),
    row(p.task, 'task', 'Index names', false, p.feature, 'feature'),
    row(p.partTask, 'task', 'Tidy up', false, p.part, 'component'),
    row(p.looseTask, 'task', 'Write notes', false, null, null),
    row(p.phase, 'phase', 'First release', false, p.part, 'component'),
  ].sort(byId));
  assert.deepEqual(rows.map((r) => r.kind), ['feature', 'feature', 'task', 'task', 'task', 'phase']);
  assert.deepEqual(requests, [`GET /api/projects/${p.pid}/snapshot`]);
});

test('MCP list items: filtered by kind, by status, and by both', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list, tool } = connect(tokens.create('loop', 'drafts').token);
  const ids = async (args: object) => (await list({ project_id: p.pid, ...args })).map((r) => r.id).sort();
  const sorted = (...x: string[]) => x.sort();
  assert.deepEqual(await ids({ kind: 'feature' }), sorted(p.feature, p.loose));
  assert.deepEqual(await ids({ kind: 'task' }), sorted(p.task, p.partTask, p.looseTask));
  assert.deepEqual(await ids({ kind: 'phase' }), [p.phase]);
  assert.equal((await ids({ kind: '', status: '' })).length, 6, 'empty filters are no filters');

  store.db.prepare('UPDATE entities SET status=? WHERE id IN (?,?)').run('Completed', p.task, p.loose);
  assert.deepEqual(await ids({ status: 'Completed' }), sorted(p.task, p.loose));
  assert.deepEqual(await ids({ status: ' completed ' }), sorted(p.task, p.loose));
  assert.deepEqual(await ids({ kind: 'task', status: 'Completed' }), [p.task]);
  assert.deepEqual(await ids({ kind: 'phase', status: 'Completed' }), [], 'a real status nothing has is an empty list');

  const badKind = await tool('kaiju_list_items', { project_id: p.pid, kind: 'issue' });
  assert.deepEqual(badKind, { err: true, text: '"kind" must be "feature", "task", "phase", "part" or "decision". Leave it out to list features, tasks and phases.' });
  const badStatus = await tool('kaiju_list_items', { project_id: p.pid, kind: 'task', status: 'Finished' });
  assert.ok(badStatus.err);
  assert.match(badStatus.text, /^No task can have the status "Finished"\. Use one of: .*Completed/);
});

test('MCP list items: tasks of one feature', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list, tool } = connect(tokens.create('loop', 'drafts').token);
  const second = store.create({ kind: 'task', project_id: p.pid, data: { name: 'Rank results', feature_id: p.feature } }).id;
  const rows = await list({ project_id: p.pid, feature_id: p.feature });
  assert.deepEqual(rows.map((r) => r.id).sort(), [p.task, second].sort());
  for (const r of rows) assert.deepEqual([r.kind, r.parent, r.parent_kind], ['task', p.feature, 'feature']);
  assert.deepEqual(await list({ project_id: p.pid, feature_id: p.feature, kind: 'task' }), rows, 'kind "task" says the same thing');
  assert.deepEqual(await list({ project_id: p.pid, feature_id: p.loose }), [], 'a feature without tasks gives an empty list');
  assert.deepEqual(await list({ project_id: p.pid, feature_id: '' }), await list({ project_id: p.pid }), 'an empty feature_id is no filter');
  store.db.prepare('UPDATE entities SET status=? WHERE id=?').run('Completed', second);
  assert.deepEqual((await list({ project_id: p.pid, feature_id: p.feature, status: 'Completed' })).map((r) => r.id), [second], 'it combines with status');

  for (const kind of ['feature', 'phase', 'part', 'decision']) {
    const bad = await tool('kaiju_list_items', { project_id: p.pid, feature_id: p.feature, kind });
    assert.deepEqual(bad, { err: true, text: `"feature_id" lists the tasks of one feature, so it cannot be used with kind "${kind}". Leave "kind" out or use "task".` });
  }
  const unknown = await tool('kaiju_list_items', { project_id: p.pid, feature_id: 'no-such-feature' });
  assert.deepEqual(unknown, { err: true, text: 'There is no feature with the id "no-such-feature" in this project. Use the id of a feature from kaiju_list_items with kind "feature".' });
  const notFeature = await tool('kaiju_list_items', { project_id: p.pid, feature_id: p.task });
  assert.ok(notFeature.err, 'a task id is not a feature id');
});

test('MCP list items: only unfinished items', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list, tool } = connect(tokens.create('loop', 'drafts').token);
  const ids = async (args: object) => (await list({ project_id: p.pid, ...args })).map((r) => r.id).sort();
  const sorted = (...x: string[]) => x.sort();
  const set = (status: string, ...id: string[]) => { for (const i of id) store.db.prepare('UPDATE entities SET status=? WHERE id=?').run(status, i); };
  set('Completed', p.task, p.loose);
  set('Rejected', p.looseTask);
  assert.equal((await ids({})).length, 6, 'without it the list is as before');
  assert.equal((await ids({ unfinished: false })).length, 6, 'false is no filter');
  assert.deepEqual(await ids({ unfinished: true }), sorted(p.feature, p.partTask, p.phase));
  assert.deepEqual(await ids({ unfinished: true, kind: 'task' }), [p.partTask]);
  assert.deepEqual(await ids({ unfinished: true, status: 'Completed' }), [], 'finished and unfinished together give nothing');
  assert.deepEqual(await ids({ unfinished: true, feature_id: p.feature }), [], 'it combines with feature_id');
  set('In development', p.task);
  assert.deepEqual(await ids({ unfinished: true, feature_id: p.feature }), [p.task]);

  const part = (await list({ project_id: p.pid, kind: 'part', unfinished: true })).map((r) => r.id);
  assert.deepEqual(part, [p.part], 'it works with components too');
  const bad = await tool('kaiju_list_items', { project_id: p.pid, unfinished: true, status: 'Finished' });
  assert.match(bad.text, /^No feature, task or phase can have the status "Finished"/);
});

test('MCP list items: the reply for a large project stays short', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'Big' } }).id;
  const long = 'A long description that the short list must leave out. '.repeat(40);
  for (let i = 0; i < 300; i++) store.create({ kind: i % 2 ? 'task' : 'feature', project_id: pid, data: { name: `Item ${i}`, description: long } });
  const { tool } = connect(tokens.create('loop', 'drafts').token);
  const short = await tool('kaiju_list_items', { project_id: pid });
  const rows = JSON.parse(short.text) as any[];
  assert.equal(rows.length, 300, 'nothing is left out');
  assert.equal(short.text.split('\n').length, 300, 'one line per row');
  for (const r of rows) assert.deepEqual(Object.keys(r), ['id', 'kind', 'name', 'status', 'approved', 'parent', 'parent_kind']);
  assert.ok(!short.text.includes('long description'));
  assert.ok(short.text.length < 300 * 200, `${short.text.length} characters`);
  const whole = await tool('kaiju_get_project', { project_id: pid });
  assert.ok(short.text.length * 10 < whole.text.length);
});

test('MCP list items: every power level can read it, and a token that cannot read the project cannot read it', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  for (const scope of TOKEN_SCOPES) assert.equal((await connect(tokens.create(scope, scope).token).list({ project_id: p.pid })).length, 6, scope);

  const gone = tokens.create('gone', 'full');
  tokens.revoke(gone.id);
  for (const token of [gone.token, 'kpt_not_a_real_token', '']) {
    const c = connect(token);
    const read = await c.tool('kaiju_get_project', { project_id: p.pid });
    const short = await c.tool('kaiju_list_items', { project_id: p.pid, status: 'Completed' });
    assert.ok(short.err);
    assert.deepEqual(short, read, 'refused in the same words as the project read');
    assert.ok(!short.text.includes('Search'));
  }

  const c = connect(tokens.create('loop', 'drafts').token);
  const missing = await c.tool('kaiju_list_items', { project_id: 'no-such-project' });
  assert.ok(missing.err);
  assert.deepEqual(missing, await c.tool('kaiju_get_project', { project_id: 'no-such-project' }));
});
