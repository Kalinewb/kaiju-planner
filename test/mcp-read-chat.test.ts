// kaiju_read_chat: one read-only call that gives Claude Code the owner's answers and messages as plain lines.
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

/** Puts a time on a record or comment, so the lines can be checked exactly. */
const at = (store: Store, table: 'entities' | 'comments', id: string, iso: string) =>
  store.db.prepare(`UPDATE ${table} SET ${table === 'entities' ? 'created_at' : 'at'} = ? WHERE id = ?`).run(iso, id);

test('kaiju_read_chat: listed for any token, read-only, and its description gives the question format', async (t) => {
  const { rpc } = await connector(t);
  const list = await rpc('tools/list');
  const read = list.result.tools.find((x: any) => x.name === 'kaiju_read_chat');
  assert.ok(read);
  assert.deepEqual(Object.keys(read.inputSchema.properties), ['project_id', 'since']);
  assert.deepEqual(read.inputSchema.required, ['project_id']);
  assert.match(read.description, /Any token\. Read-only\./);
  assert.match(read.description, /kaiju_add_item \(kind "decision"/);
  assert.match(read.description, /options one per line: at most 8 options, each under 120 characters/);
  assert.match(read.description, /kaiju_add_comment on the project id/);
});

test('kaiju_read_chat: says plainly that Chat is off and where to turn it on, with a drafts token', async (t) => {
  const { tool, pid, db } = await connector(t);
  const r = await tool('kaiju_read_chat', { project_id: pid });
  assert.equal(r.err, false);
  assert.match(r.text, /^Chat is turned off in this planner, so there is nothing to read\. The owner can turn it on in the app: Settings, Experimental, "Chat"\./);
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key LIKE 'chat_seen%'").get(), undefined); // reading never marks anything as seen
});

test('kaiju_read_chat: the owner\'s answers, messages and waiting questions as plain lines, and "since"', async (t) => {
  const { tool, pid, store, db } = await connector(t);
  setS(db, 'exp_chat', '1');
  const ask = (name: string, data: Record<string, string>, iso: string) => {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, ...data } });
    db.prepare("UPDATE entities SET status = 'Proposed' WHERE id = ?").run(d.id);
    at(store, 'entities', d.id, iso);
    return d.id;
  };
  const layout = ask('Layout', { question: 'Which layout first?', options: '- Simple chat\n- Full form' }, '2026-11-30T22:30:00.000Z');
  const colour = ask('Colour', { question: 'Which colour?', options: 'Red\nBlue', chosen: 'Blue' }, '2026-11-30T22:31:00.000Z');
  const prose = ask('Plan', { question: 'What next?', options: Array.from({ length: 9 }, (_, i) => `Step ${i + 1}`).join('\n') }, '2026-11-30T22:32:00.000Z');
  at(store, 'comments', store.addComment(pid, 'I have two questions for you.', 'Claude Code').id, '2026-11-30T22:35:00.000Z');
  // The owner answers Layout (as POST /answer does) and sends a message.
  store.update(layout, { data: { chosen: 'Simple chat' } }); store.approve(layout);
  at(store, 'comments', store.addComment(layout, 'Chose: Simple chat\nThe phone layout first, please.').id, '2026-11-30T22:40:00.000Z');
  at(store, 'comments', store.addComment(pid, 'Please do the phone layout first').id, '2026-11-30T22:41:00.000Z');

  const r = await tool('kaiju_read_chat', { project_id: pid });
  assert.equal(r.err, false, r.text);
  assert.equal(r.text, [
    'Chat: 2 questions are waiting for the owner\'s answer. Times are UTC, oldest first.',
    `2026-11-30 22:31 Waiting for the owner's answer to "Colour": Which colour? Options: Red | Blue. Claude suggested "Blue". [decision ${colour}]`,
    `2026-11-30 22:32 Waiting for the owner's answer to "Plan": What next? Options: ${Array.from({ length: 9 }, (_, i) => `Step ${i + 1}`).join(' | ')}. The options are not written one per line (at most 8, each under 120 characters), so the owner can only answer in writing. [decision ${prose}]`,
    '2026-11-30 22:35 Claude Code: I have two questions for you.',
    `2026-11-30 22:40 You chose "Simple chat" for "Layout": The phone layout first, please. [decision ${layout}]`,
    '2026-11-30 22:41 You: Please do the phone layout first',
  ].join('\n'));

  const since = await tool('kaiju_read_chat', { project_id: pid, since: '2026-11-30T22:36:00Z' });
  assert.equal(since.text.split('\n').length, 3);
  assert.match(since.text, /22:40 You chose "Simple chat"/);
  assert.match(since.text, /22:41 You: Please do the phone layout first$/);
  const nothing = await tool('kaiju_read_chat', { project_id: pid, since: '2026-12-01T00:00:00Z' });
  assert.match(nothing.text, /Nothing new since 2026-12-01 00:00\.$/);
  const bad = await tool('kaiju_read_chat', { project_id: pid, since: 'yesterday-ish' });
  assert.equal(bad.err, true);
  assert.match(bad.text, /"since" must be a date and time/);
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key LIKE 'chat_seen%'").get(), undefined);
});

test('kaiju_read_chat: "since" reads back past the first page of 50', async (t) => {
  const { tool, pid, store, db } = await connector(t);
  setS(db, 'exp_chat', '1');
  for (let i = 0; i < 60; i++) at(store, 'comments', store.addComment(pid, `Message ${i}`, 'Claude Code').id, new Date(Date.UTC(2026, 10, 30, 10, i)).toISOString());
  const latest = await tool('kaiju_read_chat', { project_id: pid });
  assert.match(latest.text, /Older entries are not shown/);
  assert.equal(latest.text.split('\n').filter((l) => l.includes('Message')).length, 50);
  const all = await tool('kaiju_read_chat', { project_id: pid, since: '2026-11-30T09:00:00Z' });
  const messages = all.text.split('\n').filter((l) => l.includes('Message'));
  assert.equal(messages.length, 60);
  assert.match(messages[0], /10:00 Claude Code: Message 0$/);
  assert.doesNotMatch(all.text, /Older entries/);
});
