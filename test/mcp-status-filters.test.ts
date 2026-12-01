// The connector's tools that change a status with a reason, and the ones that filter issues.
// Each check reads what the planner stored, or exactly which issues came back, not only that the call did not err.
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
import { Auth, ApiTokens } from '../server/auth.ts';
import type { TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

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
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token } });
    t.after(() => { child.kill(); });
    const lines: any[] = []; let buf = '';
    child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    let n = 0;
    const tool = async (name: string, args: unknown) => {
      const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
      for (let k = 0; k < 200; k++) {
        const m = lines.find((x) => x.id === id);
        if (m) return { err: !!m.result.isError, text: m.result.content[0].text as string };
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('no reply to ' + name);
    };
    /** The answer of a call that must succeed. */
    const ok = async (name: string, args: unknown) => { const r = await tool(name, args); assert.ok(!r.err, `${name}: ${r.text}`); return JSON.parse(r.text); };
    return { tool, ok };
  };
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const add = (project_id: string, kind: string, data: Record<string, string>) => store.create({ kind, project_id, data }).id;
  /** Everything a status change touches on one record, to compare before and after. */
  const stored = (id: string) => {
    const entity = store.get(id);
    return { entity, comments: store.comments(id), history: store.history(entity.project_id).filter((h: any) => h.entity_id === id) };
  };
  return { store, connect, project, add, stored };
}

/** The new status is on the record, and the reason is kept both as a comment and in the history. */
function assertChanged(now: { entity: { status: string }; comments: { author: string; body: string }[]; history: any[] }, from: string, to: string, note: string) {
  assert.equal(now.entity.status, to);
  assert.deepEqual(now.comments.map((c) => [c.author, c.body]), [['Claude Code', `Status ${from} → ${to}. Reason: ${note}`]]);
  const entries = now.history.filter((h) => h.action === (to === 'Completed' ? 'completed' : 'status'));
  assert.equal(entries.length, 1);
  assert.ok(entries[0].summary.endsWith(`: ${from} → ${to} (reason: ${note})`), entries[0].summary);
}

test('MCP set status with a manager token: the status changes and the note is kept', async (t) => {
  const { connect, project, add, stored } = await planner(t);
  const task = add(project('P'), 'task', { name: 'Write the search box' });
  const from = stored(task).entity.status;
  const note = 'Started on branch search-box, commit abc1234.';

  const answer = await connect('manager').ok('kaiju_set_status', { id: task, status: 'In progress', note });
  assert.equal(answer.status, 'In progress');
  assertChanged(stored(task), from, 'In progress', note);
});

test('MCP set status with an admin token: an approved feature is completed and the note is kept', async (t) => {
  const { store, connect, project, add, stored } = await planner(t);
  const feature = add(project('P'), 'feature', { name: 'Search' });
  store.approve(feature);
  const note = 'All checks pass on commit abc1234.';

  const answer = await connect('admin').ok('kaiju_set_status', { id: feature, status: 'Completed', note });
  assert.equal(answer.status, 'Completed');
  assertChanged(stored(feature), 'Approved', 'Completed', note);
});

test('MCP set status with a manager token and no note: refused, asking for a reason, and nothing changes', async (t) => {
  const { connect, project, add, stored } = await planner(t);
  const task = add(project('P'), 'task', { name: 'Write the search box' });
  const before = stored(task);
  const { tool } = connect('manager');

  for (const extra of [{}, { note: '' }, { note: '  ok  ' }]) {
    const r = await tool('kaiju_set_status', { id: task, status: 'In progress', ...extra });
    assert.ok(r.err, JSON.stringify(extra));
    assert.match(r.text, /Say why in "note" \(at least 3 characters\)/);
    assert.deepEqual(stored(task), before);
  }
});

for (const verdict of ['Verified', "Won't fix"]) {
  test(`MCP close issue as "${verdict}": the status and the note are stored`, async (t) => {
    const { connect, project, add, stored } = await planner(t);
    const issue = add(project('P'), 'issue', { name: 'Button is cut off' });
    const note = 'Checked on a 360 px phone.';

    const answer = await connect('admin').ok('kaiju_close_issue', { id: issue, verdict, note });
    assert.equal(answer.status, verdict);
    assertChanged(stored(issue), 'Open', verdict, note);
  });
}

test('MCP close issue: a bad verdict, a short note and a record that is not an issue each say why and change nothing', async (t) => {
  const { connect, project, add, stored } = await planner(t);
  const pid = project('P');
  const issue = add(pid, 'issue', { name: 'Button is cut off' });
  const task = add(pid, 'task', { name: 'Write the search box' });
  const before = [stored(issue), stored(task)];
  const { tool } = connect('admin');

  for (const [args, message] of [
    [{ id: issue, verdict: 'Duplicate', note: 'Same as another one.' }, /^verdict must be "Verified" or "Won't fix"\.$/],
    [{ id: issue, verdict: 'Verified', note: ' ok ' }, /^Say why in "note" \(at least 3 characters\)\.$/],
    [{ id: task, verdict: 'Verified', note: 'Checked it.' }, /^That is not an issue\.$/],
  ] as const) {
    const r = await tool('kaiju_close_issue', args);
    assert.ok(r.err, String(message));
    assert.match(r.text, message);
    assert.deepEqual([stored(issue), stored(task)], before);
  }
});

/**
 * Issues spread over two components, one nested in the other, plus one elsewhere and one with no component:
 * every status group, several severities, and one issue that belongs to a component only through its feature.
 */
async function issues(t: test.TestContext) {
  const { store, connect, project, add } = await planner(t);
  const pid = project('P');
  const outer = add(pid, 'part', { name: 'Outer' });
  const inner = add(pid, 'part', { name: 'Inner', parent_id: outer });
  const other = add(pid, 'part', { name: 'Other' });
  const feature = add(pid, 'feature', { name: 'Sign in', part_id: inner });
  const issue = (name: string, status: string, data: Record<string, string>) => {
    const id = add(pid, 'issue', { name, ...data });
    if (status !== 'Open') store.setStatus(id, status);
    return name;
  };
  issue('Outer open', 'Open', { part_id: outer, severity: 'High' });
  issue('Outer retest', 'Fixed (needs retest)', { part_id: outer, severity: 'Low' });
  issue('Inner open', 'In progress', { part_id: inner, severity: 'Low' });
  issue('Inner closed', 'Verified', { part_id: inner, severity: 'High' });
  issue('Feature open', 'Confirmed', { feature_id: feature });
  issue('Other open', 'Open', { part_id: other, severity: 'High' });
  issue('Loose closed', "Won't fix", {});
  const open = ['Feature open', 'Inner open', 'Other open', 'Outer open'];
  const all = [...open, 'Inner closed', 'Loose closed', 'Outer retest'].sort();
  return { pid, outer, inner, open, all, ...connect('drafts') };
}

test('MCP list issues: each filter returns only the matching issues', async (t) => {
  const { pid, outer, inner, open, all, ok } = await issues(t);
  const titles = async (filter: Record<string, unknown>) => (await ok('kaiju_list_issues', { project_id: pid, ...filter })).map((r: any) => r.title).sort();

  assert.deepEqual(await titles({}), all);
  assert.deepEqual(await titles({ status: 'all' }), all);
  assert.deepEqual(await titles({ status: 'open' }), open);
  assert.deepEqual(await titles({ status: 'retest' }), ['Outer retest']);
  assert.deepEqual(await titles({ status: 'closed' }), ['Inner closed', 'Loose closed']);
  assert.deepEqual(await titles({ severity: 'High' }), ['Inner closed', 'Other open', 'Outer open']);
  assert.deepEqual(await titles({ severity: 'Not set' }), ['Feature open', 'Loose closed']);
  assert.deepEqual(await titles({ part_id: outer }), ['Outer open', 'Outer retest']);
  assert.deepEqual(await titles({ part_id: outer, inside: false }), ['Outer open', 'Outer retest']);
  assert.deepEqual(await titles({ part_id: outer, inside: true }), ['Feature open', 'Inner closed', 'Inner open', 'Outer open', 'Outer retest']);
  assert.deepEqual(await titles({ part_id: inner }), ['Feature open', 'Inner closed', 'Inner open']);
  assert.deepEqual(await titles({ part_id: outer, inside: true, status: 'open', severity: 'Low' }), ['Inner open']);
});

test('MCP issues brief: open issues only by default, and status, component and inside each narrow it', async (t) => {
  const { pid, outer, open, all, ok } = await issues(t);
  const brief = async (filter: Record<string, unknown>) => {
    const r = await ok('kaiju_issues_brief', { project_id: pid, ...filter });
    const titles = [...r.markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]).sort();
    assert.equal(r.count, titles.length);
    return titles;
  };

  assert.deepEqual(await brief({}), open);
  assert.deepEqual(await brief({ status: 'all' }), all);
  assert.deepEqual(await brief({ status: 'retest' }), ['Outer retest']);
  assert.deepEqual(await brief({ status: 'closed' }), ['Inner closed', 'Loose closed']);
  assert.deepEqual(await brief({ part_id: outer }), ['Outer open']);
  assert.deepEqual(await brief({ part_id: outer, inside: true }), ['Feature open', 'Inner open', 'Outer open']);
  assert.deepEqual(await brief({ part_id: outer, status: 'all' }), ['Outer open', 'Outer retest']);
});
