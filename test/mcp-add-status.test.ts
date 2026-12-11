// kaiju_add_item: an issue may carry "status" and "status_note" in its data, and one call then adds it and sets the status
// through the ordinary status route. Token powers are the server's, unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

async function planner(t: test.TestContext, scope: string) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth });
  const requests: string[] = [];
  const server = serve({ fetch: (req, env) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return app.fetch(req, env); }, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: new ApiTokens(db).create('loop', scope as any).token });
  t.after(() => { kill(); });
  const tool = async (args: unknown) => {
    const m = await call('tools/call', { name: 'kaiju_add_item', arguments: args });
    const text = m.result.content[0].text as string;
    return { err: !!m.result.isError, text, json: m.result.isError ? null : JSON.parse(text) };
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const issues = () => store.list({ project_id: pid, kind: 'issue' });
  const writes = () => requests.filter((r) => !r.startsWith('GET '));
  return { store, db, pid, tool, issues, writes, requests };
}

const count = (db: any, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number;

test('a manager token records a fixed issue in one call: added, status set, note kept as a comment', async (t) => {
  const { store, pid, tool, issues, writes } = await planner(t, 'manager');
  const r = await tool({ project_id: pid, kind: 'issue', data: { name: 'Door sticks', problem: 'It sticks', status: 'Fixed (needs retest)', status_note: 'Planed the frame in commit abc123.' } });
  assert.ok(!r.err, r.text);
  assert.equal(r.json.status, 'Fixed (needs retest)');
  assert.equal(r.json.data.name, 'Door sticks');
  assert.equal(r.json.data.problem, 'It sticks');
  assert.ok(!('status' in r.json.data) && !('status_note' in r.json.data), 'status is not stored as a field');
  assert.equal(r.json.ignored_fields, undefined);
  assert.equal(issues().length, 1);
  assert.equal(store.get(r.json.id).status, 'Fixed (needs retest)');
  assert.ok(store.comments(r.json.id).some((c: any) => /Planed the frame in commit abc123\./.test(c.body)), 'the evidence note is a comment');
  assert.deepEqual(writes(), ['POST /api/entities', `POST /api/entities/${r.json.id}/status`]);
});

test('an admin token and the status spelled in other capitals work too', async (t) => {
  const { pid, tool } = await planner(t, 'admin');
  const r = await tool({ project_id: pid, kind: 'issue', data: { name: 'Window', status: 'fixed (needs retest)', status_note: 'Checked on the test build.' } });
  assert.ok(!r.err, r.text);
  assert.equal(r.json.status, 'Fixed (needs retest)');
});

test('a status without a note is refused before anything is created', async (t) => {
  const { db, pid, tool, issues, writes } = await planner(t, 'manager');
  const before = [count(db, 'entities'), count(db, 'history'), count(db, 'comments')];
  for (const data of [{ name: 'X', status: 'Fixed (needs retest)' }, { name: 'X', status: 'Fixed (needs retest)', status_note: '' }, { name: 'X', status: 'Fixed (needs retest)', status_note: ' ok ' }, { name: 'X', status: 'Fixed (needs retest)', status_note: 7 }]) {
    const r = await tool({ project_id: pid, kind: 'issue', data });
    assert.ok(r.err);
    assert.match(r.text, /Nothing was saved/);
    assert.match(r.text, /"status_note"/);
  }
  assert.deepEqual(writes(), [], 'no write reached the planner');
  assert.equal(issues().length, 0);
  assert.deepEqual([count(db, 'entities'), count(db, 'history'), count(db, 'comments')], before);
});

test('a status the planner does not know is refused before anything is created, naming the real ones', async (t) => {
  const { pid, tool, issues, writes } = await planner(t, 'manager');
  for (const status of ['Done', 7]) {
    const r = await tool({ project_id: pid, kind: 'issue', data: { name: 'X', status, status_note: 'Checked it.' } });
    assert.ok(r.err);
    assert.match(r.text, /Nothing was saved/);
    if (status === 'Done') assert.match(r.text, /Fixed \(needs retest\)/);
  }
  assert.deepEqual(writes(), []);
  assert.equal(issues().length, 0);
});

test('a drafts token is too weak: the issue is added, the answer says its status was not changed, and the status stays', async (t) => {
  const { store, pid, tool, issues } = await planner(t, 'drafts');
  const r = await tool({ project_id: pid, kind: 'issue', data: { name: 'Door sticks', problem: 'It sticks', status: 'Fixed (needs retest)', status_note: 'Planed the frame.' } });
  assert.ok(!r.err, r.text);
  assert.match(r.json.message, /The issue was added, but its status was not changed/);
  assert.match(r.json.message, /manager/i, 'says what the token would need');
  assert.match(r.json.message, /do not add the issue again/);
  assert.equal(issues().length, 1);
  assert.equal(r.json.status, store.get(r.json.id).status);
  assert.notEqual(r.json.status, 'Fixed (needs retest)');
  assert.equal(r.json.data.name, 'Door sticks');
  assert.ok(!('status_note' in r.json.data));
  assert.equal(store.comments(r.json.id).length, 0, 'no note comment without the status change');
});

test('a manager token may not set Verified: the issue is added and the answer says so in words', async (t) => {
  const { pid, tool, issues } = await planner(t, 'manager');
  const r = await tool({ project_id: pid, kind: 'issue', data: { name: 'Door sticks', status: 'Verified', status_note: 'I looked at it.' } });
  assert.ok(!r.err, r.text);
  assert.match(r.json.message, /added, but its status was not changed/);
  assert.match(r.json.message, /Only you can set an issue to "Verified"/);
  assert.notEqual(r.json.status, 'Verified');
  assert.equal(issues().length, 1);
});

test('without a status the call is as before: one write, same answer, and other kinds are left alone', async (t) => {
  const { pid, tool, writes } = await planner(t, 'drafts');
  const plain = await tool({ project_id: pid, kind: 'issue', data: { name: 'Plain', problem: 'p' } });
  assert.ok(!plain.err, plain.text);
  assert.deepEqual(writes(), ['POST /api/entities']);
  assert.equal(plain.json.message, undefined);
  assert.equal(plain.json.data.problem, 'p');
  // An empty status counts as none.
  const empty = await tool({ project_id: pid, kind: 'issue', data: { name: 'Empty', status: '' } });
  assert.ok(!empty.err, empty.text);
  // Only an issue takes a status here: on another kind the planner reports the field as not saved, as it always did.
  const debt = await tool({ project_id: pid, kind: 'debt', data: { name: 'Old hinge', status: 'Resolved', status_note: 'Replaced it.' } });
  assert.ok(!debt.err, debt.text);
  assert.match(JSON.stringify(debt.json.ignored_fields), /status/);
  assert.notEqual(debt.json.status, 'Resolved');
});

test('the tool still has the same arguments and now describes status and status_note', async (t) => {
  const { call } = (() => { const c = mcpClient({ KAIJU_CHECK: '' }); t.after(() => { c.kill(); }); return c; })();
  const list = (await call('tools/list')).result.tools as any[];
  const add = list.find((x) => x.name === 'kaiju_add_item');
  assert.deepEqual(Object.keys(add.inputSchema.properties), ['project_id', 'kind', 'data']);
  assert.match(add.description, /"status"/);
  assert.match(add.description, /"status_note"/);
});
