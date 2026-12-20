// kaiju_list_items with kind "decision": one short row per decision, listed only when asked for.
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

function fill(store: Store) {
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const part = add('part', { name: 'App', type: 'Application' });
  const feature = add('feature', { name: 'Search', part_id: part });
  const task = add('task', { name: 'Index names', feature_id: feature });
  const inPart = add('decision', { name: 'Pick a database', part_id: part, question: 'Which one?' });
  const aboutFeature = add('decision', { name: 'Fuzzy search?', feature_id: feature });
  const loose = add('decision', { name: 'Name of the product' });
  store.approve(inPart);
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  store.create({ kind: 'decision', project_id: other, data: { name: 'Elsewhere' } });
  return { pid, part, feature, task, inPart, aboutFeature, loose };
}

test('MCP list decisions: one short row per decision, from the one snapshot read', async (t) => {
  const { store, tokens, connect, requests } = await planner(t);
  const p = fill(store);
  const rows = await connect(tokens.create('loop', 'drafts').token).list({ project_id: p.pid, kind: 'decision' });
  const row = (id: string, name: string, approved: boolean, parent: string | null, parent_kind: string | null) =>
    ({ id, kind: 'decision', name, status: store.get(id).status, approved, parent, parent_kind });
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual([...rows].sort(byId), [
    row(p.inPart, 'Pick a database', true, p.part, 'component'),
    row(p.aboutFeature, 'Fuzzy search?', false, p.feature, 'feature'),
    row(p.loose, 'Name of the product', false, null, null),
  ].sort(byId));
  assert.ok(!rows.some((r) => 'question' in r || 'data' in r), 'rows stay short');
  assert.deepEqual(requests, [`GET /api/projects/${p.pid}/snapshot`]);
});

test('MCP list decisions: listed only when asked for, and the tool says so', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const c = connect(tokens.create('loop', 'drafts').token);
  assert.deepEqual((await c.list({ project_id: p.pid })).map((r) => r.kind), ['feature', 'task']);
  const tool = (await c.rpc('tools/list', {})).result.tools.find((x: any) => x.name === 'kaiju_list_items');
  assert.ok(tool.inputSchema.properties.kind.enum.includes('decision'));
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['project_id', 'kind', 'status', 'feature_id', 'unfinished']);
  assert.match(tool.description, /kind "decision"/);
});

test('MCP list decisions: the status filter works, and a status decisions cannot have is explained', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list, tool } = connect(tokens.create('loop', 'drafts').token);
  store.db.prepare('UPDATE entities SET status=? WHERE id=?').run('Rejected', p.loose);
  assert.deepEqual((await list({ project_id: p.pid, kind: 'decision', status: 'rejected' })).map((r) => r.id), [p.loose]);
  const bad = await tool('kaiju_list_items', { project_id: p.pid, kind: 'decision', status: 'Finished' });
  assert.ok(bad.err);
  assert.match(bad.text, /^No decision can have the status "Finished"\. Use one of: /);
});

test('MCP list decisions: every power level can read it, and a wrong kind names decision', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  for (const scope of TOKEN_SCOPES) assert.equal((await connect(tokens.create(scope, scope).token).list({ project_id: p.pid, kind: 'decision' })).length, 3, scope);
  const bad = await connect(tokens.create('loop', 'drafts').token).tool('kaiju_list_items', { project_id: p.pid, kind: 'issue' });
  assert.deepEqual(bad, { err: true, text: '"kind" must be "feature", "task", "phase", "part" or "decision". Leave it out to list features, tasks and phases.' });
  const revoked = tokens.create('gone', 'full');
  tokens.revoke(revoked.id);
  const refused = await connect(revoked.token).tool('kaiju_list_items', { project_id: p.pid, kind: 'decision' });
  assert.ok(refused.err);
  assert.ok(!refused.text.includes('Pick a database'));
});
