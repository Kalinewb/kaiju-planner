// What kaiju_get_project sends through the connector, key by key: some lists are renamed or reshaped on the way.
// Also closing an issue as "Won't fix".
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
import type { TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

/** A planner in this process, and a way to start a connector against it with a token of any power level. */
async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-home-')); // so remembered power levels are never touched
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = (scope: TokenScope) => {
    const { token } = tokens.create(`${scope} agent`, scope);
    const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
    t.after(() => { kill(); });
    return async (name: string, args: unknown) => {
      const m = await call('tools/call', { name, arguments: args });
      assert.ok(!m.result.isError, m.result.content[0].text);
      return JSON.parse(m.result.content[0].text);
    };
  };
  const add = (project_id: string, kind: string, data: Record<string, string>) => store.create({ kind, project_id, data }).id;
  return { store, connect, add };
}

test('MCP get project: every list arrives under its name, with its records', async (t) => {
  const { store, connect, add } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'Garden planner' } }).id;
  const part = add(pid, 'part', { name: 'Web app' });

  /** Each list the connector sends, with the one record put in it. */
  const records: Record<string, { id: string; data: Record<string, string> }> = {};
  const make = (key: string, kind: string, data: Record<string, string>) => { records[key] = { id: add(pid, kind, data), data }; return records[key].id; };
  records.parts = { id: part, data: { name: 'Web app' } };
  const feature = make('features', 'feature', { name: 'Search', part_id: part });
  store.approve(feature);
  store.setStatus(feature, 'Completed', true);
  const other = add(pid, 'feature', { name: 'Export' });
  make('tasks', 'task', { name: 'Write the search box', feature_id: feature });
  make('phases', 'phase', { name: 'First release' });
  make('decisions', 'decision', { name: 'Which database?' });
  make('docs', 'doc', { name: 'How search works' });
  make('debt', 'debt', { name: 'Search reads every record' });
  make('issues', 'issue', { name: 'Button is cut off' });
  make('qa', 'qa', { name: 'Search checks', part_id: part });
  make('screenshots', 'shot', { name: 'Search on a phone', part_id: part });
  const page = add(pid, 'page', { name: 'Search screen', part_id: part });

  const confirmed = store.addLink({ project_id: pid, from_id: feature, to_id: other, type: 'depends_on', confirmed: true, source: 'user' }).id;
  const claude = connect('drafts');
  const suggested = (await claude('kaiju_suggest_link', { project_id: pid, from_id: other, to_id: feature, type: 'related', reason: 'Both list plans.' })).id;

  const got = await claude('kaiju_get_project', { project_id: pid });
  assert.deepEqual(Object.keys(got), ['project', 'parts', 'features', 'tasks', 'phases', 'decisions', 'docs', 'debt', 'issues', 'qa', 'screenshots', 'pages', 'relationships', 'summary']);
  assert.equal(got.project.id, pid);
  assert.equal(got.project.title, 'Garden planner');

  for (const [key, { id, data }] of Object.entries(records)) {
    const e = store.get(id);
    const expected = { id, title: data.name, status: e.status, approved: !!e.approved, has_unapproved_edits: false, data, needs_clarification: [] };
    if (key === 'features') {
      assert.deepEqual(got.features.map((x: any) => x.id).sort(), [feature, other].sort());
      assert.deepEqual(got.features.find((x: any) => x.id === feature), expected);
    } else assert.deepEqual(got[key], [expected], key);
  }
  assert.deepEqual(got.pages, [{ id: page, name: 'Search screen', component: part }]);
  assert.deepEqual(got.relationships.sort((a: any, b: any) => a.type.localeCompare(b.type)), [
    { id: confirmed, from_id: feature, to_id: other, type: 'depends_on', confirmed: true, source: 'user' },
    { id: suggested, from_id: other, to_id: feature, type: 'related', confirmed: false, source: 'ai' },
  ]);
  assert.equal(got.summary.progress_percent, 50);
});

test('MCP close issue as "Won\'t fix" with an admin token: the status is set and the note stays as a comment', async (t) => {
  const { store, connect, add } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'Garden planner' } }).id;
  const issue = add(pid, 'issue', { name: 'Old browser draws the page badly' });
  const note = 'That browser is no longer supported.';

  await connect('admin')('kaiju_close_issue', { id: issue, verdict: "Won't fix", note });
  assert.equal(store.get(issue).status, "Won't fix");
  assert.deepEqual(store.comments(issue).map((c) => c.body), [`Status Open → Won't fix. Reason: ${note}`]);
});
