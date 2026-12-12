// The status and update tool descriptions say what the planner really does. The rules they describe are checked
// against a real planner here, so a change to the rule or to the words breaks this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';
import { mcpClient } from './mcp-client.ts';

async function setup(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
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
    return { rpc, tool };
  };
  return { store, tokens, connect };
}

async function descriptions(t: test.TestContext) {
  const { tokens, connect, store } = await setup(t);
  const { rpc, tool } = connect(tokens.create('d', 'drafts').token);
  const list = (await rpc('tools/list')).result.tools as { name: string; description: string }[];
  const get = (n: string) => list.find((x) => x.name === n)!.description;
  return { get, store, tokens, connect, tool };
}

test('kaiju_set_status names issues and every status an issue may have', async (t) => {
  const { get } = await descriptions(t);
  const d = get('kaiju_set_status');
  assert.match(d, /\bissue\b/);
  const statuses = KINDS.issue.statuses ?? [];
  assert.ok(statuses.length >= 7, 'the issue statuses are read from the schema');
  const line = d.match(/issue: ([^.]*\(needs retest\)[^.]*)\./)?.[1] ?? '';
  for (const s of statuses) assert.ok(line.includes(s), `the issue line names "${s}"`);
  assert.match(d, /Verified and Won't fix need an admin or full token/);
});

test('kaiju_update_item says which power level may edit an approved item and that it then has unapproved edits', async (t) => {
  const { get } = await descriptions(t);
  const d = get('kaiju_update_item');
  assert.match(d, /approved items and text the owner wrote are refused/);
  assert.match(d, /Only an admin or full token may edit an approved item/);
  assert.match(d, /has_unapproved_edits/);
  assert.match(d, /approves it again/);
});

test('the update description matches the planner: drafts and manager refused, admin and full allowed, then unapproved edits', async (t) => {
  const { store, tokens, connect } = await descriptions(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search' } }).id;
  store.approve(id);
  for (const scope of ['drafts', 'manager'] as const) {
    const r = await connect(tokens.create(scope, scope).token).tool('kaiju_update_item', { id, data: { problem: 'Slow' } });
    assert.ok(r.err, `${scope} is refused`);
    assert.match(r.text, /approved/);
  }
  for (const scope of ['admin', 'full'] as const) {
    const { tool } = connect(tokens.create(scope, scope).token);
    const r = await tool('kaiju_update_item', { id, data: { problem: `Slow ${scope}` } });
    assert.ok(!r.err, `${scope} may edit: ${r.text}`);
    const item = JSON.parse((await tool('kaiju_get_item', { id })).text);
    assert.equal(item.approved, true);
    assert.equal(item.has_unapproved_edits, true, `${scope}'s edit leaves unapproved edits`);
  }
});
