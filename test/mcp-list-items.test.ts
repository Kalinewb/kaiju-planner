// kaiju_list_items: the short list of a project's features, tasks and phases with their ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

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
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token } });
    t.after(() => { child.kill(); });
    const lines: any[] = []; let buf = '';
    child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    let n = 0;
    const rpc = async (method: string, params?: unknown) => {
      const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      for (let k = 0; k < 200; k++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
      throw new Error('no reply to ' + method);
    };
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
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['project_id', 'kind', 'status']);
  assert.deepEqual(tool.inputSchema.properties.kind.enum, ['feature', 'task', 'phase']);
  assert.match(tool.description, /Read-only/);
  assert.deepEqual(requests, []);
});

test('MCP list items: one short row per feature, task and phase of that project, from the project read only', async (t) => {
  const { store, tokens, connect, requests } = await planner(t);
  const p = fill(store);
  const rows = await connect(tokens.create('loop', 'drafts').token).list({ project_id: p.pid });
  const row = (id: string, kind: string, name: string, approved: boolean, parent: string | null) => ({ id, kind, name, status: store.get(id).status, approved, parent });
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual([...rows].sort(byId), [
    row(p.feature, 'feature', 'Search', true, p.part),
    row(p.loose, 'feature', 'Export', false, null),
    row(p.task, 'task', 'Index names', false, p.feature),
    row(p.partTask, 'task', 'Tidy up', false, p.part),
    row(p.looseTask, 'task', 'Write notes', false, null),
    row(p.phase, 'phase', 'First release', false, p.part),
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
  assert.deepEqual(badKind, { err: true, text: '"kind" must be "feature", "task" or "phase". Leave it out to list all three.' });
  const badStatus = await tool('kaiju_list_items', { project_id: p.pid, kind: 'task', status: 'Finished' });
  assert.ok(badStatus.err);
  assert.match(badStatus.text, /^No task can have the status "Finished"\. Use one of: .*Completed/);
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
  for (const r of rows) assert.deepEqual(Object.keys(r), ['id', 'kind', 'name', 'status', 'approved', 'parent']);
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
