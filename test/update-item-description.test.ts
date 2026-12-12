// The kaiju_update_item description says which tokens may edit an approved item. Each claim is checked against what the planner does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const app = createApp({ store, auth });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = (scope: 'drafts' | 'manager' | 'admin' | 'full') => {
    const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: tokens.create(scope, scope).token });
    t.after(() => { kill(); });
    const tool = async (name: string, args: unknown) => { const m = await call('tools/call', { name, arguments: args }); return { err: !!m.result.isError, text: m.result.content[0].text as string }; };
    return { call, tool };
  };
  const approvedFeature = () => {
    const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
    const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search', problem: 'Slow' } }).id;
    store.approve(id);
    return { pid, id };
  };
  return { store, connect, approvedFeature };
}

const unapprovedEdits = async (tool: (n: string, a: unknown) => Promise<{ err: boolean; text: string }>, pid: string, id: string) => {
  const r = await tool('kaiju_get_project', { project_id: pid });
  assert.ok(!r.err, r.text);
  return JSON.parse(r.text).features.find((f: any) => f.id === id).has_unapproved_edits as boolean;
};

test('kaiju_update_item description: drafts and manager tokens are refused on an approved item, as it says', async (t) => {
  const { connect, store, approvedFeature } = await planner(t);
  const { call } = connect('drafts');
  const list = (await call('tools/list')).result.tools as { name: string; description: string }[];
  const d = list.find((x) => x.name === 'kaiju_update_item')!.description;
  assert.match(d, /With a drafts or manager token[^.]*approved items and text the owner wrote are refused/);
  for (const scope of ['drafts', 'manager'] as const) {
    const { pid, id } = approvedFeature();
    const { tool } = connect(scope);
    const r = await tool('kaiju_update_item', { id, data: { behavior: 'Finds things fast' } });
    assert.ok(r.err, `${scope}: refused`);
    assert.match(r.text, /has been approved/);
    assert.equal(store.get(id).data.behavior, undefined, `${scope}: nothing was saved`);
    assert.equal(await unapprovedEdits(tool, pid, id), false, `${scope}: the item has no unapproved edits`);
  }
});

test('kaiju_update_item description: an admin or full token edits an approved item, which then has unapproved edits', async (t) => {
  const { connect, store, approvedFeature } = await planner(t);
  const { call } = connect('full');
  const list = (await call('tools/list')).result.tools as { name: string; description: string }[];
  const d = list.find((x) => x.name === 'kaiju_update_item')!.description;
  assert.match(d, /Only an admin or full token may edit an approved item/);
  assert.match(d, /has_unapproved_edits is true in kaiju_get_item and kaiju_get_project/);
  assert.match(d, /until the owner approves it again/);
  assert.match(d, /does not refuse an admin or full token/);
  for (const scope of ['admin', 'full'] as const) {
    const { pid, id } = approvedFeature();
    const { tool } = connect(scope);
    assert.equal(await unapprovedEdits(tool, pid, id), false, `${scope}: approved and unchanged`);
    const r = await tool('kaiju_update_item', { id, data: { problem: 'Very slow' } });
    assert.ok(!r.err, `${scope}: ${r.text}`);
    assert.equal(store.get(id).data.problem, 'Very slow', `${scope}: saved`);
    assert.equal(await unapprovedEdits(tool, pid, id), true, `${scope}: kaiju_get_project says it has unapproved edits`);
    const item = await tool('kaiju_get_item', { id });
    assert.ok(!item.err, item.text);
    assert.equal(JSON.parse(item.text).has_unapproved_edits, true, `${scope}: kaiju_get_item says so too`);
    store.approve(id);
    assert.equal(await unapprovedEdits(tool, pid, id), false, `${scope}: approving again clears it`);
  }
});
