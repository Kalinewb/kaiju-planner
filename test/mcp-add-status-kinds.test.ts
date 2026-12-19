// kaiju_add_item: a task, decision, debt item, phase or component may carry "status" and "status_note" in its data, as an
// issue does, and one call then adds it and sets the status through the ordinary status route. Token powers are the server's.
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
  const writes = () => requests.filter((r) => !r.startsWith('GET '));
  const total = () => (db.prepare('SELECT COUNT(*) AS n FROM entities').get() as any).n as number;
  return { store, pid, tool, writes, total };
}

test('a manager token creates a task with status Planned in one call, with the note kept as a comment', async (t) => {
  const { store, pid, tool, writes } = await planner(t, 'manager');
  const r = await tool({ project_id: pid, kind: 'task', data: { name: 'Fit the hinge', status: 'Planned', status_note: 'Agreed in this morning\'s plan.' } });
  assert.ok(!r.err, r.text);
  assert.equal(r.json.status, 'Planned');
  assert.equal(r.json.data.name, 'Fit the hinge');
  assert.ok(!('status' in r.json.data) && !('status_note' in r.json.data));
  assert.equal(r.json.message, undefined);
  assert.equal(store.get(r.json.id).status, 'Planned');
  assert.ok(store.comments(r.json.id).some((c: any) => /Agreed in this morning's plan\./.test(c.body)));
  assert.deepEqual(writes(), ['POST /api/entities', `POST /api/entities/${r.json.id}/status`]);
});

test('an admin token and other capitals work for a task, a debt item, a phase and a component', async (t) => {
  const { pid, tool } = await planner(t, 'admin');
  const cases: [string, string, string][] = [['task', 'in progress', 'In progress'], ['debt', 'RESOLVED', 'Resolved'], ['phase', 'On hold', 'On hold'], ['part', 'planned', 'Planned']];
  for (const [kind, asked, want] of cases) {
    const r = await tool({ project_id: pid, kind, data: { name: `A ${kind}`, status: asked, status_note: 'Checked just now.' } });
    assert.ok(!r.err, r.text);
    assert.equal(r.json.status, want, kind);
  }
});

test('a manager token creates a debt item with status and note; a decision keeps the rule that it is approved only by approving', async (t) => {
  const { pid, tool, store } = await planner(t, 'manager');
  const debt = await tool({ project_id: pid, kind: 'debt', data: { name: 'Old hinge', status: 'Resolved', status_note: 'Replaced it in commit abc123.' } });
  assert.ok(!debt.err, debt.text);
  assert.equal(debt.json.status, 'Resolved');
  assert.ok(store.comments(debt.json.id).some((c: any) => /commit abc123/.test(c.body)));
  const rejected = await tool({ project_id: pid, kind: 'decision', data: { name: 'Use oak', status: 'Rejected', status_note: 'Too dear.' } });
  assert.ok(!rejected.err, rejected.text);
  assert.equal(rejected.json.status, 'Rejected');
  const approved = await tool({ project_id: pid, kind: 'decision', data: { name: 'Use pine', status: 'Approved', status_note: 'Owner agreed.' } });
  assert.ok(!approved.err, approved.text);
  assert.match(approved.json.message, /The decision was added, but its status was not changed/);
  assert.notEqual(approved.json.status, 'Approved');
});

test("a drafts token's status is not applied: the item is added and the answer says so", async (t) => {
  const { pid, tool, store, total } = await planner(t, 'drafts');
  for (const kind of ['task', 'debt', 'decision', 'phase', 'part']) {
    const noun = { task: 'task', debt: 'technical debt item', decision: 'decision', phase: 'roadmap phase', part: 'component' }[kind]!;
    const before = total();
    const r = await tool({ project_id: pid, kind, data: { name: `Drafted ${kind}`, status: kind === 'debt' ? 'Resolved' : kind === 'decision' ? 'Rejected' : 'Completed', status_note: 'Done and checked.' } });
    assert.ok(!r.err, r.text);
    assert.equal(total(), before + 1, kind);
    assert.match(r.json.message, new RegExp(`The ${noun} was added, but its status was not changed`));
    assert.match(r.json.message, /manager/i, 'says what the token would need');
    assert.match(r.json.message, new RegExp(`do not add the ${noun} again`));
    assert.notEqual(r.json.status, 'Completed');
    assert.notEqual(r.json.status, 'Resolved');
    assert.notEqual(r.json.status, 'Rejected');
    assert.equal(r.json.status, store.get(r.json.id).status);
    assert.equal(store.comments(r.json.id).length, 0, 'no note comment without the status change');
  }
});

test('an unknown status is refused with the valid values, and nothing is created', async (t) => {
  const { pid, tool, writes, total } = await planner(t, 'manager');
  const before = total();
  const valid: Record<string, RegExp> = { task: /Backlog, Planned, In progress, In review, Testing, Completed/, debt: /Open, Planned, Resolved, Dismissed/, decision: /Not decided, Proposed, Approved, Rejected, Superseded/, phase: /Not started, In progress, Completed, On hold/, part: /Not started, Planned, In development, Testing, Completed, On hold/ };
  for (const [kind, list] of Object.entries(valid)) {
    for (const status of ['Done', 'Verified', 7]) {
      const r = await tool({ project_id: pid, kind, data: { name: 'X', status, status_note: 'Checked it.' } });
      assert.ok(r.err, kind);
      assert.match(r.text, /Nothing was saved/);
      if (typeof status === 'string') { assert.match(r.text, list, kind); assert.match(r.text, new RegExp(`"${status}" is not a status`)); }
    }
  }
  assert.deepEqual(writes(), [], 'no write reached the planner');
  assert.equal(total(), before);
});

test('a status without a note is refused before anything is created', async (t) => {
  const { pid, tool, writes, total } = await planner(t, 'manager');
  const before = total();
  for (const note of [undefined, '', ' ok ', 7]) {
    const r = await tool({ project_id: pid, kind: 'task', data: { name: 'X', status: 'Planned', ...(note === undefined ? {} : { status_note: note }) } });
    assert.ok(r.err);
    assert.match(r.text, /Nothing was saved/);
    assert.match(r.text, /"status_note"/);
    assert.match(r.text, /add the task as it is/);
  }
  assert.deepEqual(writes(), []);
  assert.equal(total(), before);
});

test('a documentation page has no status: refused in words, nothing is created', async (t) => {
  const { pid, tool, writes, total } = await planner(t, 'manager');
  const r = await tool({ project_id: pid, kind: 'doc', data: { name: 'How it works', status: 'Planned', status_note: 'Checked it.' } });
  assert.ok(r.err);
  assert.match(r.text, /Nothing was saved\. A documentation page has no status/);
  assert.deepEqual(writes(), []);
  assert.equal(total(), 1, 'only the project exists');
  const plain = await tool({ project_id: pid, kind: 'doc', data: { name: 'How it works', body: 'It works.' } });
  assert.ok(!plain.err, plain.text);
});

test('without a status the call is as before, and a feature keeps starting as Proposed', async (t) => {
  const { pid, tool, writes } = await planner(t, 'manager');
  const task = await tool({ project_id: pid, kind: 'task', data: { name: 'Plain', status: '' } });
  assert.ok(!task.err, task.text);
  assert.equal(task.json.message, undefined);
  assert.deepEqual(writes(), ['POST /api/entities']);
  const feature = await tool({ project_id: pid, kind: 'feature', data: { name: 'Door', status: 'Planned', status_note: 'Because.' } });
  assert.ok(!feature.err, feature.text);
  assert.equal(feature.json.status, 'Proposed');
  assert.match(JSON.stringify(feature.json.ignored_fields), /status/);
});
