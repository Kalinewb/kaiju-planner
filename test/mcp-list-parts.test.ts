// kaiju_list_items with kind "part": one row per component, listed only when asked for.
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
  const app = add('part', { name: 'App', type: 'Application' });
  const screen = add('part', { name: 'Screens', type: 'Module', parent_id: app });
  const bare = add('part', { name: 'Notes' });
  store.approve(app);
  const feature = add('feature', { name: 'Search', part_id: app });
  const task = add('task', { name: 'Index names', feature_id: feature });
  const phase = add('phase', { name: 'First release' });
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  store.create({ kind: 'part', project_id: other, data: { name: 'Elsewhere' } });
  return { pid, app, screen, bare, feature, task, phase };
}

test('MCP list parts: one row per component with its type, the component it lives inside, and parent_kind', async (t) => {
  const { store, tokens, connect, requests } = await planner(t);
  const p = fill(store);
  const rows = await connect(tokens.create('loop', 'drafts').token).list({ project_id: p.pid, kind: 'part' });
  const row = (id: string, name: string, type: string | null, approved: boolean, parent: string | null) =>
    ({ id, kind: 'part', name, type, status: store.get(id).status, approved, parent, parent_kind: parent ? 'component' : null });
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual([...rows].sort(byId), [
    row(p.app, 'App', 'Application', true, null),
    row(p.screen, 'Screens', 'Module', false, p.app),
    row(p.bare, 'Notes', null, false, null),
  ].sort(byId));
  assert.deepEqual(Object.keys(rows.find((r) => r.id === p.screen)).sort(),
    ['approved', 'id', 'kind', 'name', 'parent', 'parent_kind', 'status', 'type']);
  assert.deepEqual(requests, [`GET /api/projects/${p.pid}/snapshot`]);
});

test('MCP list parts: components are listed only when asked for', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list } = connect(tokens.create('loop', 'drafts').token);
  const plain = await list({ project_id: p.pid });
  assert.deepEqual(plain.map((r) => r.id), [p.feature, p.task, p.phase]);
  assert.deepEqual(plain.map((r) => r.kind), ['feature', 'task', 'phase']);
  assert.deepEqual(plain.map((r) => r.parent_kind), ['component', 'feature', null]);
});

test('MCP list parts: the status filter works, and a status components cannot have is explained', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  const { list, tool } = connect(tokens.create('loop', 'drafts').token);
  store.db.prepare('UPDATE entities SET status=? WHERE id=?').run('Completed', p.screen);
  assert.deepEqual((await list({ project_id: p.pid, kind: 'part', status: 'completed' })).map((r) => r.id), [p.screen]);
  const bad = await tool('kaiju_list_items', { project_id: p.pid, kind: 'part', status: 'Finished' });
  assert.ok(bad.err);
  assert.match(bad.text, /^No part can have the status "Finished"\. Use one of: /);
});

test('MCP list parts: every power level can read it, and a wrong kind names part', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const p = fill(store);
  for (const scope of TOKEN_SCOPES) assert.equal((await connect(tokens.create(scope, scope).token).list({ project_id: p.pid, kind: 'part' })).length, 3, scope);
  const bad = await connect(tokens.create('loop', 'drafts').token).tool('kaiju_list_items', { project_id: p.pid, kind: 'component' });
  assert.deepEqual(bad, { err: true, text: '"kind" must be "feature", "task", "phase", "part" or "decision". Leave it out to list features, tasks and phases.' });
  const revoked = tokens.create('gone', 'full');
  tokens.revoke(revoked.id);
  const refused = await connect(revoked.token).tool('kaiju_list_items', { project_id: p.pid, kind: 'part' });
  assert.ok(refused.err);
  assert.ok(!refused.text.includes('Screens'));
});
