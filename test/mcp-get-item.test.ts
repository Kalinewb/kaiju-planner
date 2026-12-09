// kaiju_get_item: one record, any kind, read in full by its id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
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
  return { store, tokens, requests, connect };
}

function fill(store: Store) {
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' } }).id;
  const draft = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search', description: 'Find things by name.', part_id: part, requirements: 'Fast\nForgiving' } }).id;
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'Index names', feature_id: draft, part_id: part } }).id;
  return { pid, part, draft, task };
}

test('MCP get item: the tool is listed, takes an id, and the earlier tools are still there', async (t) => {
  const { connect, requests } = await planner(t);
  const { tools } = (await connect('kpt_unused').rpc('tools/list')).result;
  const one = tools.find((x: any) => x.name === 'kaiju_get_item');
  assert.deepEqual(one.inputSchema.required, ['id']);
  assert.deepEqual(Object.keys(one.inputSchema.properties), ['id']);
  assert.match(one.description, /Read-only/);
  for (const name of ['kaiju_get_issue', 'kaiju_get_project', 'kaiju_list_items', 'kaiju_get_brief']) assert.ok(tools.some((x: any) => x.name === name), name);
  assert.deepEqual(requests, []);
});

test('MCP get item: a draft feature comes back with every field, its status, approval and parent', async (t) => {
  const { store, tokens, connect, requests } = await planner(t);
  const p = fill(store);
  const r = await connect(tokens.create('loop', 'drafts').token).tool('kaiju_get_item', { id: p.draft });
  assert.ok(!r.err, r.text);
  const item = JSON.parse(r.text);
  const e = store.get(p.draft);
  assert.equal(item.id, p.draft);
  assert.equal(item.kind, 'feature');
  assert.equal(item.title, 'Search');
  assert.equal(item.status, e.status);
  assert.equal(item.approved, false);
  assert.equal(item.has_unapproved_edits, false);
  assert.equal(item.parent, p.part);
  assert.equal(item.project_id, p.pid);
  assert.deepEqual(item.data, { ...e.data });
  assert.equal(item.data.requirements, 'Fast\nForgiving');
  assert.equal(item.data.description, 'Find things by name.');
  assert.ok(!('revisions' in item) && !('referencedBy' in item), 'no earlier versions or referenced-by list');
  assert.deepEqual(requests, [`GET /api/entities/${p.draft}`], 'one read of the existing route');

  store.approve(p.draft);
  const after = JSON.parse((await connect(tokens.create('loop2', 'drafts').token).tool('kaiju_get_item', { id: p.draft })).text);
  assert.equal(after.approved, true);
});

test('MCP get item: a task shows its feature as the parent', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const item = JSON.parse((await connect(tokens.create('loop', 'drafts').token).tool('kaiju_get_item', { id: p.task })).text);
  assert.equal(item.kind, 'task');
  assert.equal(item.title, 'Index names');
  assert.equal(item.parent, p.draft);
  assert.equal(item.approved, false);
  assert.equal(item.data.feature_id, p.draft);
  // A component with nothing above it has no parent.
  const top = JSON.parse((await connect(tokens.create('loop2', 'drafts').token).tool('kaiju_get_item', { id: p.part })).text);
  assert.equal(top.kind, 'part');
  assert.equal(top.parent, null);
});

test('MCP get item: every kind of token may read it', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  for (const scope of TOKEN_SCOPES) {
    const r = await connect(tokens.create(`loop-${scope}`, scope).token).tool('kaiju_get_item', { id: p.task });
    assert.ok(!r.err, `${scope}: ${r.text}`);
    assert.equal(JSON.parse(r.text).id, p.task, scope);
  }
});

test('MCP get item: an unknown or empty id gets a plain error', async (t) => {
  const { store, tokens, connect } = await planner(t);
  fill(store);
  const { tool } = connect(tokens.create('loop', 'drafts').token);
  const none = await tool('kaiju_get_item', { id: 'no-such-id' });
  assert.deepEqual(none, { err: true, text: 'There is no record with the id "no-such-id". Check the id; kaiju_list_items shows the ids of a project\'s features, tasks and phases.' });
  const empty = await tool('kaiju_get_item', {});
  assert.ok(empty.err);
  assert.match(empty.text, /Give the "id"/);
});
