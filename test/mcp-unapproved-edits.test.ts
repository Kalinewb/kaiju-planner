// kaiju_get_project: has_unapproved_edits agrees with the planner's own rule (hasUnapprovedChanges).
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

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

async function flag(get: (n: string, a: unknown) => Promise<{ err: boolean; text: string }>, pid: string, id: string) {
  const r = await get('kaiju_get_project', { project_id: pid });
  assert.ok(!r.err, r.text);
  return JSON.parse(r.text).features.find((f: any) => f.id === id).has_unapproved_edits as boolean;
}

test('MCP unapproved edits: follows the planner rule through approval, an empty save, a real change and a clearing', async (t) => {
  const { store, tokens, connect } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search', problem: 'Slow' } }).id;
  const { tool } = connect(tokens.create('loop', 'drafts').token);
  assert.equal(await flag(tool, pid, id), false, 'a draft is not approved');
  store.approve(id);
  assert.equal(await flag(tool, pid, id), false, 'right after approval');
  store.update(id, { data: { behavior: '' } });
  assert.equal(await flag(tool, pid, id), false, 'an empty value in a field the approved version lacks');
  store.update(id, { data: { problem: 'Very slow' } });
  assert.equal(await flag(tool, pid, id), true, 'a real text change');
  store.update(id, { data: { problem: 'Slow' } });
  assert.equal(await flag(tool, pid, id), false, 'changed back');
  store.update(id, { data: { problem: '' } });
  assert.equal(await flag(tool, pid, id), true, 'an approved text cleared');
});
