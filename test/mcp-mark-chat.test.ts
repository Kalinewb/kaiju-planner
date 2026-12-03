// kaiju_mark_chat and the mark suffix on kaiju_read_chat lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { setS } from '../server/settings.ts';

async function connector(t: test.TestContext, scope = 'drafts') {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('chat reader', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: url, KAIJU_TOKEN: token, KAIJU_CHECK: '' } });
  t.after(() => { child.kill(); server.close(); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let next = 1;
  const rpc = async (method: string, params?: unknown) => {
    const id = next++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let n = 0; n < 200; n++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('no reply to ' + method);
  };
  const tool = async (name: string, args: unknown) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: !!r.result.isError, text: r.result.content[0].text as string }; };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { db, store, pid, rpc, tool };
}

const at = (store: Store, id: string, iso: string) => store.db.prepare('UPDATE comments SET at = ? WHERE id = ?').run(iso, id);

test('kaiju_mark_chat: listed with its arguments and a description of when to mark', async (t) => {
  const { rpc } = await connector(t, 'admin');
  const m = (await rpc('tools/list')).result.tools.find((x: any) => x.name === 'kaiju_mark_chat');
  assert.ok(m);
  assert.deepEqual(Object.keys(m.inputSchema.properties), ['message_id', 'state', 'note']);
  assert.deepEqual(m.inputSchema.required, ['message_id', 'state']);
  assert.match(m.description, /starting on it, mark it "working"; when finished, mark it "done" with one short sentence/);
  assert.match(m.description, /Needs an admin or full token/);
});

test('kaiju_mark_chat: marks a fixture message, and a later mark replaces the earlier one', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'admin');
  setS(db, 'exp_chat', '1'); setS(db, 'exp_chat_receipts', '1');
  const id = store.addComment(pid, 'Please do the phone layout first').id;
  const w = await tool('kaiju_mark_chat', { message_id: id, state: 'working' });
  assert.equal(w.err, false, w.text);
  assert.match(w.text, /working on it/);
  const d = await tool('kaiju_mark_chat', { message_id: id, state: 'done', note: 'Phone layout is in.' });
  assert.equal(d.err, false, d.text);
  const row = db.prepare('SELECT state, note FROM chat_marks WHERE comment_id = ?').get(id) as any;
  assert.deepEqual({ ...row }, { state: 'done', note: 'Phone layout is in.' });
});

test('kaiju_mark_chat: says plainly that the marks are off and where to turn them on', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'admin');
  setS(db, 'exp_chat', '1');
  const id = store.addComment(pid, 'Hello').id;
  const r = await tool('kaiju_mark_chat', { message_id: id, state: 'working' });
  assert.equal(r.err, false);
  assert.match(r.text, /Read and done marks are off/);
  assert.match(r.text, /Settings, Experimental/);
  assert.equal(db.prepare('SELECT 1 FROM chat_marks').get(), undefined);
});

test('kaiju_mark_chat: the planner\'s refusals come back unchanged', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'admin');
  setS(db, 'exp_chat', '1'); setS(db, 'exp_chat_receipts', '1');
  const id = store.addComment(pid, 'Hello').id;
  const bad = await tool('kaiju_mark_chat', { message_id: id, state: 'finished' });
  assert.equal(bad.err, true);
  assert.ok(bad.text.startsWith('Nothing was marked. Send "state" as "working" (you are on it) or "done" (it is finished).'));
  const missing = await tool('kaiju_mark_chat', { message_id: 'nope', state: 'done' });
  assert.equal(missing.err, true);
  assert.match(missing.text, /^That message is not there\./);
  const theirs = await tool('kaiju_mark_chat', { message_id: store.addComment(pid, 'From Claude', 'Claude Code').id, state: 'done' });
  assert.equal(theirs.err, true);
  assert.match(theirs.text, /^Only the owner's own messages and answers can be marked\./);
});

test('kaiju_mark_chat: a drafts token gets the planner\'s refusal', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'drafts');
  setS(db, 'exp_chat', '1'); setS(db, 'exp_chat_receipts', '1');
  const r = await tool('kaiju_mark_chat', { message_id: store.addComment(pid, 'Hello').id, state: 'done' });
  assert.equal(r.err, true);
  assert.match(r.text, /admin/);
  assert.equal(db.prepare('SELECT 1 FROM chat_marks').get(), undefined);
});

test('kaiju_read_chat: the mark suffix appears only with receipts on, and lines are unchanged with them off', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'admin');
  setS(db, 'exp_chat', '1');
  const mine = store.addComment(pid, 'Please do the phone layout first').id; at(store, mine, '2026-11-30T22:41:00.000Z');
  const other = store.addComment(pid, 'On it', 'Claude Code').id; at(store, other, '2026-11-30T22:42:00.000Z');
  const off = await tool('kaiju_read_chat', { project_id: pid });
  assert.equal(off.err, false, off.text);
  assert.doesNotMatch(off.text, /\[message |not marked yet|working on it/);
  assert.match(off.text, /^2026-11-30 22:41 You: Please do the phone layout first$/m);
  assert.match(off.text, /^2026-11-30 22:42 Claude Code: On it$/m);

  setS(db, 'exp_chat_receipts', '1');
  const on = await tool('kaiju_read_chat', { project_id: pid });
  assert.match(on.text, new RegExp(`^2026-11-30 22:41 You: Please do the phone layout first \\[message ${mine}\\] \\(not marked yet\\)$`, 'm'));
  assert.match(on.text, /^2026-11-30 22:42 Claude Code: On it$/m); // the team's lines carry no suffix
  await tool('kaiju_mark_chat', { message_id: mine, state: 'working' });
  assert.match((await tool('kaiju_read_chat', { project_id: pid })).text, new RegExp(`\\[message ${mine}\\] \\(working on it\\)$`, 'm'));
  await tool('kaiju_mark_chat', { message_id: mine, state: 'done', note: 'Done.' });
  assert.match((await tool('kaiju_read_chat', { project_id: pid })).text, new RegExp(`\\[message ${mine}\\] \\(done\\)$`, 'm'));
});

test('kaiju_read_chat: an answered line gets the suffix too, after the decision id', async (t) => {
  const { tool, pid, store, db } = await connector(t, 'admin');
  setS(db, 'exp_chat', '1'); setS(db, 'exp_chat_receipts', '1');
  const d = store.create({ kind: 'decision', project_id: pid, data: { name: 'Layout', question: 'Which?', options: 'A\nB' } });
  db.prepare("UPDATE entities SET status = 'Proposed' WHERE id = ?").run(d.id);
  store.update(d.id, { data: { chosen: 'A' } }); store.approve(d.id);
  const c = store.addComment(d.id, 'Chose: A'); at(store, c.id, '2026-11-30T22:40:00.000Z');
  const r = await tool('kaiju_read_chat', { project_id: pid });
  assert.match(r.text, new RegExp(`You chose "A" for "Layout" \\[decision ${d.id}\\] \\[message ${c.id}\\] \\(not marked yet\\)$`, 'm'));
});
