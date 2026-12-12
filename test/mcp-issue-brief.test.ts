// kaiju_list_issues: "brief" keeps short rows, "limit" caps the number of rows, and without them the rows are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

type Row = Record<string, unknown>;
const BRIEF_KEYS = ['comments', 'feature_id', 'id', 'part_id', 'severity', 'status', 'title', 'updated_at', 'where'];

test('MCP list issues: brief and limit', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'drafts');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-brief-'));
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(home, { recursive: true, force: true }); });

  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const part = add('part', { name: 'Outer' });
  const feature = add('feature', { name: 'Sign in' });
  const first = add('issue', { name: 'First', part_id: part, feature_id: feature, severity: 'High', problem: 'LONG PROBLEM TEXT', fix: 'LONG FIX TEXT' });
  add('issue', { name: 'Second', problem: 'another problem' });
  add('issue', { name: 'Third' });
  store.addComment(first, 'a comment');

  const list = async (args: Record<string, unknown> = {}) => {
    const m = await call('tools/call', { name: 'kaiju_list_issues', arguments: { project_id: pid, ...args } });
    assert.ok(!m.result.isError, m.result.content[0].text);
    return JSON.parse(m.result.content[0].text) as Row[];
  };
  const refused = async (args: Record<string, unknown>) => {
    const m = await call('tools/call', { name: 'kaiju_list_issues', arguments: { project_id: pid, ...args } });
    assert.ok(m.result.isError); return m.result.content[0].text as string;
  };

  const full = await list();
  assert.equal(full.length, 3);
  for (const r of full) for (const k of ['problem', 'suggested_fix', 'priority', 'type', 'part_id', 'feature_id', 'comments']) assert.ok(k in r, k);
  assert.ok(!('updated_at' in full[0]), 'default rows are unchanged');
  const one = full.find((r) => r.id === first)!;
  assert.equal(one.problem, 'LONG PROBLEM TEXT'); assert.equal(one.suggested_fix, 'LONG FIX TEXT');

  // brief: only the short fields; the long text is left out
  const brief = await list({ brief: true });
  assert.deepEqual(brief.map((r) => r.id), full.map((r) => r.id));
  for (const r of brief) assert.deepEqual(Object.keys(r).sort(), BRIEF_KEYS);
  const b = brief.find((r) => r.id === first)!;
  assert.equal(b.title, 'First'); assert.equal(b.severity, 'High'); assert.equal(b.where, 'Outer');
  assert.equal(b.part_id, part); assert.equal(b.feature_id, feature); assert.equal(b.comments, 1); assert.equal(one.comments, 1);
  assert.match(String(b.updated_at), /^\d{4}-\d\d-\d\d/);
  assert.ok(!JSON.stringify(brief).includes('LONG'));
  assert.deepEqual(await list({ brief: false }), full);

  // limit: first rows in the usual order; full rows when brief is off
  const two = await list({ limit: 2 });
  assert.deepEqual(two, full.slice(0, 2));
  assert.ok('problem' in two[0]);
  assert.deepEqual(await list({ limit: 99 }), full);

  // brief with limit
  const bl = await list({ brief: true, limit: 2 });
  assert.deepEqual(bl, brief.slice(0, 2));
  assert.ok(!('problem' in bl[0]));

  // a bad value says what to do
  for (const limit of [0, -1, 1.5, '2']) assert.match(await refused({ limit }), /whole number of 1 or more/);
  assert.match(await refused({ brief: 'yes' }), /true or false/);

  // the tool names both options
  const tools = (await call('tools/list', {})).result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[];
  const d = tools.find((x) => x.name === 'kaiju_list_issues')!;
  assert.match(d.description, /brief=true/); assert.match(d.description, /limit/);
  assert.ok('brief' in d.inputSchema.properties && 'limit' in d.inputSchema.properties);
});
