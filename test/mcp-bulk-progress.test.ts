// kaiju_record_progress: several comments and statuses in one call, through the same routes as kaiju_add_comment and
// kaiju_set_status, so every token level is limited exactly as before. Each check reads what the planner stored.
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

async function planner(t: test.TestContext, scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create(`${scope} agent`, scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-progress-home-'));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(home, { recursive: true, force: true }); });
  const tool = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    return { err: !!m.result.isError, text: m.result.content[0].text as string };
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const task = (name: string) => store.create({ kind: 'task', project_id: pid, data: { name } }).id;
  const record = (entries: unknown) => tool('kaiju_record_progress', { entries });
  const comments = (id: string) => store.comments(id).map((c) => c.body);
  return { store, call, tool, pid, task, record, comments };
}

test('the tool is listed with its entries, and kaiju_add_comment and kaiju_set_status are unchanged', async (t) => {
  const p = await planner(t, 'manager');
  const tools = (await p.call('tools/list')).result.tools as { name: string; description: string; inputSchema: any }[];
  const t1 = tools.find((x) => x.name === 'kaiju_record_progress')!;
  assert.deepEqual(t1.inputSchema.required, ['entries']);
  assert.deepEqual(Object.keys(t1.inputSchema.properties.entries.items.properties), ['id', 'comment', 'status', 'note']);
  assert.match(t1.description, /at most 50/i);
  assert.match(t1.description, /manager, admin or full token/);
  assert.deepEqual(Object.keys(tools.find((x) => x.name === 'kaiju_set_status')!.inputSchema.properties), ['id', 'status', 'note']);
  assert.deepEqual(Object.keys(tools.find((x) => x.name === 'kaiju_add_comment')!.inputSchema.properties), ['id', 'body']);
});

test('a manager token records comments and statuses in order, one line per entry', async (t) => {
  const p = await planner(t, 'manager');
  const a = p.task('A'); const b = p.task('B'); const c = p.task('C');
  const r = await p.record([
    { id: a, comment: 'Started on it.' },
    { id: b, status: 'In progress', note: 'Branch opened.' },
    { id: c, comment: 'Done in abc123.', status: 'In review', note: 'Merged to next.' },
  ]);
  assert.ok(!r.err, r.text);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '3 of 3 done.');
  assert.equal(lines.length, 4);
  assert.match(lines[1], new RegExp(`^1\\. ${a} done: comment added\\.$`));
  assert.match(lines[2], new RegExp(`^2\\. ${b} done: status set to In progress\\.$`));
  assert.match(lines[3], new RegExp(`^3\\. ${c} done: comment added, status set to In review\\.$`));
  assert.deepEqual(p.comments(a), ['Started on it.']);
  assert.equal(p.store.get(b).status, 'In progress');
  assert.deepEqual(p.comments(c).includes('Done in abc123.'), true);
  assert.equal(p.store.get(c).status, 'In review');
});

test('a token that may not set statuses is refused for statuses and comments in the planner\'s own words, and nothing is saved', async (t) => {
  const p = await planner(t, 'drafts');
  const a = p.task('A'); const b = p.task('B');
  const r = await p.record([{ id: a, status: 'In progress', note: 'Started.' }, { id: b, comment: 'Hello.' }, { id: a, comment: 'And this.', status: 'Testing', note: 'Tried it.' }]);
  assert.ok(!r.err, r.text);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '0 of 3 done, 3 failed.');
  for (const line of lines.slice(1)) { assert.match(line, / failed: /); assert.match(line, /this needs "manager"/); assert.doesNotMatch(line, / done/); }
  assert.doesNotMatch(r.text, /status set to|comment added/);
  assert.equal(p.store.get(a).status, 'Backlog');
  assert.deepEqual(p.comments(a), []); assert.deepEqual(p.comments(b), []);
});

test('a failed entry does not stop the ones after it, and is never reported as done', async (t) => {
  const p = await planner(t, 'manager');
  const a = p.task('A'); const b = p.task('B');
  const r = await p.record([
    { id: a, comment: 'First.' },
    { id: 'no-such-id', comment: 'Lost.' },
    { id: b, status: 'Not a real status', note: 'Because.' },
    { id: b, comment: 'Last.', status: 'In progress', note: 'Going.' },
  ]);
  assert.ok(!r.err, r.text);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '2 of 4 done, 2 failed.');
  assert.match(lines[1], /^1\. .* done: comment added\.$/);
  assert.match(lines[2], /^2\. no-such-id failed: comment not added \(.+\)\.$/);
  assert.match(lines[3], /^3\. .* failed: status not changed \(.+\)\.$/);
  assert.match(lines[4], /^4\. .* done: comment added, status set to In progress\.$/);
  assert.doesNotMatch(lines[2] + lines[3], /done/);
  assert.deepEqual(p.comments(a), ['First.']);
  assert.equal(p.store.get(b).status, 'In progress');
  assert.ok(p.comments(b).includes('Last.'));
});

test('a refused status does not hide a comment that was saved, and the line says both', async (t) => {
  const p = await planner(t, 'manager');
  const issue = p.store.create({ kind: 'issue', project_id: p.pid, data: { name: 'Crash', problem: 'It crashes.' } }).id;
  const r = await p.record([{ id: issue, comment: 'Retested, fine.', status: 'Verified', note: 'Checked by hand.' }]);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '0 of 1 done, 1 failed.');
  assert.match(lines[1], /failed: status not changed \(.*Only you can set an issue to "Verified"/);
  assert.match(lines[1], /Done before that: comment added\./);
  assert.deepEqual(p.comments(issue), ['Retested, fine.']);
  assert.equal(p.store.get(issue).status, 'Open');
});

test('entries that are not usable are named, with what to do, and nothing is sent for them', async (t) => {
  const p = await planner(t, 'manager');
  const a = p.task('A');
  const r = await p.record([
    'text', { comment: 'No id.' }, { id: a }, { id: a, status: 'In progress' }, { id: a, comment: 5 }, { id: a, status: 'In progress', note: 'Okay.' },
  ]);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '1 of 6 done, 5 failed.');
  assert.match(lines[1], /^1\. failed: this entry is not \{id, comment, status, note\}/);
  assert.match(lines[2], /^2\. failed: no "id"/);
  assert.match(lines[3], /give a "comment", a "status" or both/);
  assert.match(lines[4], /needs a "note" of at least 3 characters/);
  assert.match(lines[5], /must be text/);
  assert.match(lines[6], /done: status set to In progress/);
  assert.equal(p.store.get(a).status, 'In progress');
  assert.deepEqual(p.comments(a), ['Status Backlog → In progress. Reason: Okay.']); // only the last entry reached the planner
});

test('more than 50 entries are refused with a plain message and nothing is recorded; exactly 50 are accepted', async (t) => {
  const p = await planner(t, 'manager');
  const a = p.task('A');
  const over = await p.record(Array.from({ length: 51 }, (_, i) => ({ id: a, comment: `n${i}` })));
  assert.ok(over.err);
  assert.match(over.text, /Too many entries \(51\): send at most 50 at a time, then send the rest in another call\. Nothing was recorded\./);
  assert.deepEqual(p.comments(a), []);
  const fifty = await p.record(Array.from({ length: 50 }, (_, i) => ({ id: a, comment: `n${i}` })));
  assert.ok(!fifty.err, fifty.text);
  assert.equal(fifty.text.split('\n')[0], '50 of 50 done.');
  assert.deepEqual(p.comments(a), Array.from({ length: 50 }, (_, i) => `n${i}`));
});

test('an empty or missing list is refused with what to send', async (t) => {
  const p = await planner(t, 'manager');
  for (const args of [{ entries: [] }, {}, { entries: 'x' }]) {
    const r = await p.tool('kaiju_record_progress', args);
    assert.ok(r.err);
    assert.match(r.text, /Give "entries"/);
    assert.match(r.text, /Nothing was recorded/);
  }
});
