// kaiju_list_issues rows carry the ids of the issue's component and feature (empty text when none),
// and keep every field callers already read.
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

test('MCP list issues: every row has part_id and feature_id, empty when none, and keeps the old fields', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'drafts');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-ids-'));
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(home, { recursive: true, force: true }); });

  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const part = add('part', { name: 'Outer' });
  const feature = add('feature', { name: 'Sign in' });
  const both = add('issue', { name: 'Both', part_id: part, feature_id: feature, problem: 'p' });
  const onlyPart = add('issue', { name: 'Only component', part_id: part });
  const onlyFeature = add('issue', { name: 'Only feature', feature_id: feature });
  const neither = add('issue', { name: 'Neither' });

  const m = await call('tools/call', { name: 'kaiju_list_issues', arguments: { project_id: pid } });
  assert.ok(!m.result.isError, m.result.content[0].text);
  const rows = JSON.parse(m.result.content[0].text) as Record<string, unknown>[];
  assert.equal(rows.length, 4);
  const row = (id: string) => rows.find((r) => r.id === id)!;

  assert.equal(row(both).part_id, part); assert.equal(row(both).feature_id, feature);
  assert.equal(row(onlyPart).part_id, part); assert.strictEqual(row(onlyPart).feature_id, '');
  assert.strictEqual(row(neither).part_id, ''); assert.strictEqual(row(neither).feature_id, '');
  // A feature with no component of its own leaves the component empty.
  assert.strictEqual(row(onlyFeature).part_id, ''); assert.equal(row(onlyFeature).feature_id, feature);

  for (const r of rows) {
    for (const key of ['id', 'title', 'status', 'severity', 'priority', 'priority_why', 'priority_why_written_by', 'type', 'where', 'problem', 'suggested_fix', 'fix_written_by', 'comments']) {
      assert.ok(key in r, `${String(r.title)}: ${key} is still there`);
    }
    assert.equal(typeof r.part_id, 'string'); assert.equal(typeof r.feature_id, 'string');
  }
  assert.equal(row(both).title, 'Both'); assert.equal(row(both).where, 'Outer'); assert.equal(row(both).problem, 'p');
});
