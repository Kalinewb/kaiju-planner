// What Claude Code sessions and build loops already rely on: the rows kaiju_list_issues returns when called with only a
// project, and the record kaiju_add_item makes when no status is given. Rows are checked key by key, so new keys are fine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, type TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

/** An in-process planner with one empty project, and a connector for it that has its own empty home folder. */
async function planner(t: test.TestContext, scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-rows-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token } });
  t.after(() => { child.kill(); rmSync(home, { recursive: true, force: true }); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let n = 0;
  /** Calls a tool, fails the test if it is refused, and returns its reply. */
  const tool = async (name: string, args: unknown) => {
    const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    for (let k = 0; k < 200; k++) {
      const m = lines.find((x) => x.id === id);
      if (m) { assert.ok(!m.result.isError, m.result.content[0].text); return JSON.parse(m.result.content[0].text); }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('no reply to ' + name);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { store, pid, tool };
}

test('MCP list issues: with only a project, each issue is one row with the values callers read', async (t) => {
  const { store, pid, tool } = await planner(t, 'drafts');
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const outer = add('part', { name: 'Outer' });
  const inner = add('part', { name: 'Inner', parent_id: outer });
  const feature = add('feature', { name: 'Sign in' });
  const full = add('issue', {
    name: 'Button is cut off', part_id: inner, feature_id: feature, type: 'Visual / UX', severity: 'High',
    problem: 'Half of the button is hidden.', fix: 'Let the row wrap.', steps: 'Open the page on a phone.',
    expected: 'The whole button shows.', found_in: 'abc1234',
  });
  const suggested = add('issue', { name: 'Slow search', part_id: inner, type: 'Performance', severity: 'Blocker', problem: 'Search takes ten seconds.' });
  await tool('kaiju_update_item', { id: suggested, data: { fix: 'Add an index.' } });
  store.setStatus(suggested, 'Confirmed');
  const bare = add('issue', { name: 'Something odd' });
  store.addComment(full, 'Seen again today.');

  const rows = await tool('kaiju_list_issues', { project_id: pid }) as Record<string, unknown>[];
  assert.equal(rows.length, 3);
  const expected = [
    {
      id: full, title: 'Button is cut off', status: 'Open', severity: 'High', type: 'Visual / UX', where: 'Outer > Inner',
      problem: 'Half of the button is hidden.', suggested_fix: 'Let the row wrap.', fix_written_by: 'owner', comments: 1,
    },
    {
      id: suggested, title: 'Slow search', status: 'Confirmed', severity: 'Blocker', type: 'Performance', where: 'Outer > Inner',
      problem: 'Search takes ten seconds.', suggested_fix: 'Add an index.', fix_written_by: 'Claude (suggestion)', comments: 0,
    },
    {
      id: bare, title: 'Something odd', status: 'Open', severity: 'Not set', type: 'Bug', where: '',
      problem: '', suggested_fix: '', fix_written_by: null, comments: 0,
    },
  ];
  for (const want of expected) {
    const row = rows.find((r) => r.id === want.id);
    assert.ok(row, `no row for "${want.title}"`);
    for (const [key, value] of Object.entries(want)) assert.strictEqual(row[key], value, `${want.title}: ${key}`);
  }
});

// A drafts token and a full token take different routes on the server, and start a feature differently.
for (const [scope, featureStatus] of [['drafts', 'Proposed'], ['full', 'Idea']] as const) {
  test(`MCP add item with a ${scope} token and no status: an open issue and a feature in "${featureStatus}", unapproved and marked as Claude's text`, async (t) => {
    const { store, pid, tool } = await planner(t, scope);
    const cases = [
      { kind: 'issue', status: 'Open', data: { name: 'Crash on save', problem: 'It closes.', fix: 'Check for an empty name.' } },
      { kind: 'feature', status: featureStatus, data: { name: 'Export', description: 'Save a copy of the plan.' } },
    ];
    for (const c of cases) {
      const added = await tool('kaiju_add_item', { project_id: pid, kind: c.kind, data: c.data });
      const saved = store.get(added.id);
      assert.equal(saved.project_id, pid, c.kind);
      assert.equal(saved.kind, c.kind);
      assert.equal(saved.status, c.status, c.kind);
      assert.ok(!saved.approved, `${c.kind} must start unapproved`);
      for (const [key, value] of Object.entries(c.data)) {
        assert.equal(saved.data[key], value, `${c.kind}: ${key}`);
        assert.equal(saved.prov[key], 'ai', `${c.kind}: ${key} is marked as Claude's`);
      }
    }
  });
}
