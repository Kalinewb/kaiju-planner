import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { latestTeamReport } from '../server/team.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';

// Every tool the connector had before this one. Claude Code sessions and build loops call them by name.
const EARLIER_TOOLS = [
  'kaiju_get_schema', 'kaiju_list_projects', 'kaiju_get_project', 'kaiju_bulk_import', 'kaiju_add_item', 'kaiju_update_item',
  'kaiju_suggest_link', 'kaiju_set_status', 'kaiju_add_comment', 'kaiju_get_comments', 'kaiju_delete_item', 'kaiju_list_trash',
  'kaiju_restore', 'kaiju_import_documents', 'kaiju_upload_screenshots', 'kaiju_get_design', 'kaiju_list_issues', 'kaiju_get_issue',
  'kaiju_issues_brief', 'kaiju_whoami', 'kaiju_needs_you', 'kaiju_approve', 'kaiju_approve_many', 'kaiju_close_issue',
  'kaiju_confirm_link', 'kaiju_assistant_settings', 'kaiju_get_brief',
];

async function connect(t: test.TestContext, scope: string) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: url, KAIJU_TOKEN: token } });
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-team-'));
  t.after(() => { child.kill(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let n = 0;
  const rpc = async (method: string, params?: unknown) => {
    const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let k = 0; k < 200; k++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('no reply to ' + method);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const file = (name: string, content: string) => { const path = join(dir, name); writeFileSync(path, content); return path; };
  const send = async (path: unknown, project_id = pid) => {
    const r = await rpc('tools/call', { name: 'kaiju_send_team_report', arguments: { project_id, path } });
    return { err: !!r.result.isError, text: r.result.content[0].text as string };
  };
  const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n;
  return { db, store, rpc, pid, dir, file, send, rows };
}

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `T-${i}`, handle: `r${i}`, text: `message ${i}` }));
const FIXTURE = JSON.stringify({ generated_at: '2026-01-31T15:00:00Z', roles: items(9), tasks: items(15), feed: items(42), standup: 'Today: search.' }, null, 2);

test('MCP team report: the tool is listed with its arguments, and every earlier tool is still there', async (t) => {
  const { rpc } = await connect(t, 'full');
  const { tools } = (await rpc('tools/list')).result;
  const names = tools.map((x: any) => x.name);
  for (const name of EARLIER_TOOLS) assert.ok(names.includes(name), name);
  const tool = tools.find((x: any) => x.name === 'kaiju_send_team_report');
  assert.deepEqual(tool.inputSchema.required, ['project_id', 'path']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['project_id', 'path']);
  assert.match(tool.description, /admin or full token/);
  assert.match(tool.description, /1 MB/);
});

test('MCP team report: a local file is sent and the reply counts what arrived', async (t) => {
  const { store, pid, file, send } = await connect(t, 'admin');
  saveExperimentalSettings(store.db, { team_page: true });
  const r = await send(file('report.json', FIXTURE));
  assert.deepEqual(r, { err: false, text: 'Sent: 9 roles, 15 tasks, 42 messages' });
  assert.equal(latestTeamReport(store, pid).report.feed[41].text, 'message 41');
  // one of each, from a file saved by Windows with a byte order mark
  const one = await send(file('ONE.JSON', '﻿' + JSON.stringify({ generated_at: '2026-01-31T16:00:00Z', roles: items(1), tasks: items(1), feed: items(1) })));
  assert.deepEqual(one, { err: false, text: 'Sent: 1 role, 1 task, 1 message' });
});

test('MCP team report: files that are not a report of at most 1 MB are refused in plain words and not sent', async (t) => {
  const { store, dir, file, send, rows, db } = await connect(t, 'full');
  saveExperimentalSettings(store.db, { team_page: true });
  mkdirSync(join(dir, 'folder.json'));
  const cases: [unknown, RegExp][] = [
    [file('report.txt', FIXTURE), /Only a \.json file/],
    [file('secret.key', 'nope'), /Only a \.json file/],
    [undefined, /Only a \.json file/],
    [file('big.json', JSON.stringify({ generated_at: '2026-01-31T15:00:00Z', standup: 'x'.repeat(1024 * 1024) })), /over 1 MB/],
    [join(dir, 'missing.json'), /Could not read a file/],
    [join(dir, 'folder.json'), /is not a file/],
    [file('broken.json', '{"generated_at":'), /not valid JSON/],
    [file('list.json', '[1]'), /not a team report/],
    [file('settings.json', '{"password":"hunter2"}'), /not a team report/],
  ];
  for (const [path, why] of cases) {
    const r = await send(path);
    assert.ok(r.err, String(path));
    assert.match(r.text, why);
    assert.match(r.text, /Nothing was sent\.$/);
    assert.doesNotMatch(r.text, /hunter2|ENOENT|SyntaxError/);
  }
  assert.equal(rows(), 0);
  assert.equal((db.prepare('SELECT last_used FROM api_tokens').get() as { last_used: string | null }).last_used, null); // the planner was never asked
});

test("MCP team report: the planner's refusals come through", async (t) => {
  const { store, file, send, rows } = await connect(t, 'full');
  const path = file('report.json', FIXTURE);
  const off = await send(path);
  assert.ok(off.err); assert.match(off.text, /AI team page is turned off\. Turn it on in Settings, Experimental\./);
  saveExperimentalSettings(store.db, { team_page: true });
  assert.match((await send(path, 'nope')).text, /project was not found/);
  assert.equal(rows(), 0);
});

test('MCP team report: a manager token is told it needs an admin token', async (t) => {
  const { store, file, send, rows } = await connect(t, 'manager');
  saveExperimentalSettings(store.db, { team_page: true });
  const r = await send(file('report.json', FIXTURE));
  assert.ok(r.err); assert.match(r.text, /needs "admin"/);
  assert.equal(rows(), 0);
});
