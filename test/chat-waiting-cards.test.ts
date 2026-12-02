import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { chatFeed, CHAT_PAGE } from '../server/chat.ts';
import { setS } from '../server/settings.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const chatPage: string = '../web/src/chat.tsx';
const { loadChat } = await import(chatPage);

const minute = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
/** A project with one waiting question made at minute `cardAt`, and `comments` comments at minutes 1..comments. */
function build(comments: number, cardAt: number) {
  const db = openDb(':memory:'); const store = new Store(db);
  setS(db, 'exp_chat', '1');
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const d = store.create({ kind: 'decision', project_id: pid, data: { name: 'Layout', question: 'Which layout?', options: 'Simple\nFull' } });
  db.prepare("UPDATE entities SET status = 'Proposed', created_at = ? WHERE id = ?").run(minute(cardAt), d.id);
  for (let i = 1; i <= comments; i++) db.prepare('UPDATE comments SET at = ? WHERE id = ?').run(minute(i), store.addComment(pid, `m${i}`, 'Claude Code').id);
  return { db, store, pid, card: d.id };
}
/** Reads every page back with `before`, newest first, the way "Show earlier messages" does. */
function readAll(store: Store, pid: string) {
  const pages = [chatFeed(store, pid)];
  while (pages[pages.length - 1].has_more) {
    const last = pages[pages.length - 1].entries;
    pages.push(chatFeed(store, pid, (last.find((e) => e.type !== 'card') ?? last[0]).at));
  }
  return pages;
}
const key = (e: any) => `${e.type}|${e.decision_id ?? ''}|${e.at}|${e.body ?? ''}`;

test('a waiting question older than 60 comments is on the first page, and waiting counts the cards shown', () => {
  const { store, pid, card } = build(60, 0);
  const first = chatFeed(store, pid);
  assert.equal(first.waiting, 1);
  assert.equal(first.entries.filter((e) => e.type === 'card').length, first.waiting);
  assert.equal((first.entries.find((e) => e.type === 'card') as any).decision_id, card);
  assert.equal(first.entries.filter((e) => e.type === 'comment').length, CHAT_PAGE);
  assert.equal(first.has_more, true);
  assert.deepEqual(first.entries.map((e) => e.at), [...first.entries.map((e) => e.at)].sort()); // time order
});

test('paging back with before: no card twice, no message lost, and has_more ends', () => {
  const { store, pid } = build(120, 5);
  const pages = readAll(store, pid);
  const seen = pages.flatMap((p) => p.entries).map(key);
  assert.equal(new Set(seen).size, seen.length, 'an entry came twice');
  assert.equal(seen.filter((k) => k.startsWith('card|')).length, 1);
  for (let i = 1; i <= 120; i++) assert.ok(seen.some((k) => k.endsWith(`|m${i}`)), `m${i} was lost`);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].entries.filter((e) => e.type === 'card').length, 1);
  assert.equal(pages[1].entries.some((e) => e.type === 'card'), false);
  assert.equal(pages[2].has_more, false);
});

test('a short conversation still shows its card in time order', () => {
  const { store, pid } = build(3, 2);
  const f = chatFeed(store, pid);
  assert.deepEqual(f.entries.map((e: any) => e.body ?? 'card'), ['m1', 'card', 'm2', 'm3']);
  assert.equal(f.has_more, false);
});

test('once the question is answered it is an ordinary entry again, back in its place in time', () => {
  const { store, pid, card, db } = build(120, 5);
  store.update(card, { data: { chosen: 'Simple' } }); store.approve(card);
  db.prepare('UPDATE comments SET at = ? WHERE id = ?').run(minute(7), store.addComment(card, 'Chose: Simple', 'You').id);
  const first = chatFeed(store, pid);
  assert.equal(first.waiting, 0);
  assert.equal(first.entries.some((e) => e.type === 'card' || e.type === 'answered'), false); // not on page 1 any more
  const pages = readAll(store, pid);
  const all = pages.flatMap((p) => p.entries);
  const at = pages.at(-1)!.entries.findIndex((e) => e.type === 'answered');
  assert.ok(at >= 0, 'the answered card is on an older page');
  assert.equal(all.filter((e) => e.type === 'answered').length, 1);
  assert.equal(new Set(all.map(key)).size, all.length);
  const last = pages.at(-1)!.entries;
  assert.deepEqual(last.map((e) => e.at), [...last.map((e) => e.at)].sort());
});

test('the web page puts a pinned question back in time order when it reads earlier pages', async () => {
  const { store, pid } = build(120, 5);
  const get = async (before?: string) => chatFeed(store, pid, before) as never;
  const v = await loadChat(get, minute(1));
  assert.equal(v.state, 'chat');
  const ats = v.entries.map((e: any) => e.at);
  assert.deepEqual(ats, [...ats].sort());
  const bodies = v.entries.map((e: any) => e.body ?? 'card');
  assert.equal(bodies.indexOf('card'), 5); // after m1..m5... and before m6
  assert.equal(bodies.length, 121);
  assert.equal(v.has_more, false);
});

test('kaiju_read_chat lists a pinned question in time order, oldest first', async (t) => {
  const { store, pid, db } = build(120, 5);
  const { token } = new ApiTokens(db).create('chat reader', 'drafts');
  const server = serve({ fetch: createApp({ store, auth: new Auth(db) }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token, KAIJU_CHECK: '' } });
  t.after(() => { child.kill(); server.close(); });
  let buf = ''; const lines: any[] = [];
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kaiju_read_chat', arguments: { project_id: pid, since: '2025-12-31T00:00:00Z' } } }) + '\n');
  for (let n = 0; n < 200 && !lines.find((x) => x.id === 1); n++) await new Promise((r) => setTimeout(r, 25));
  const text: string = lines.find((x) => x.id === 1).result.content[0].text;
  const rows = text.split('\n').slice(1);
  assert.equal(rows.length, 121);
  assert.match(rows[5], /^2026-01-01 00:05 Waiting for the owner's answer to "Layout"/);
  assert.match(rows[4], /Claude Code: m5$/);
  assert.match(rows[6], /Claude Code: m6$/);
});
