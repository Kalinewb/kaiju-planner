// The connector's tools for listing projects, comments, relationships, delete and restore, and screen designs.
// Each check reads what the planner stored, not only whether the tool answered without an error.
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
import { newEl } from '../shared/uikit.ts';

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
  return { store, connect, project, add };
}

test('MCP list projects: each project comes with its name and its own counts', async (t) => {
  const { store, connect, project, add } = await planner(t);
  const busy = project('Garden planner');
  const [done, , asked, rejected] = ['Done', 'Waiting', 'Asked', 'Dropped'].map((name) => add(busy, 'feature', { name }));
  store.approve(done);
  store.setStatus(done, 'Completed', true);
  store.setStatus(rejected, 'Rejected', true);
  store.update(asked, { flags: { description: 'clarify' } });
  add(busy, 'task', { name: 'Open one' });
  add(busy, 'task', { name: 'Open two' });
  store.setStatus(add(busy, 'task', { name: 'Finished' }), 'Completed', true);
  const empty = project('Empty idea');
  store.approve(empty);

  const rows = await connect('manager').ok('kaiju_list_projects', {});
  assert.equal(rows.length, 2);
  const row = (id: string) => rows.find((x: any) => x.id === id);
  assert.deepEqual(row(busy), { id: busy, name: 'Garden planner', stage: store.get(busy).status, definition_approved: false, features: 3, completed: 1, open_tasks: 2, open_questions: 1, progress_percent: 33 });
  assert.deepEqual(row(empty), { id: empty, name: 'Empty idea', stage: store.get(empty).status, definition_approved: true, features: 0, completed: 0, open_tasks: 0, open_questions: 0, progress_percent: 0 });
});

test('MCP comments: an added comment is stored on the item and read back with the same words', async (t) => {
  const { store, connect, project, add } = await planner(t);
  const pid = project('P');
  const feature = add(pid, 'feature', { name: 'Search' });
  const other = add(pid, 'feature', { name: 'Export' });
  const { ok } = connect('manager');
  const body = 'Found while testing: "ä & <b>" stays as typed.\nSecond line?';

  const added = await ok('kaiju_add_comment', { id: feature, body });
  const stored = store.comments(feature);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, added.id);
  assert.equal(stored[0].body, body);
  assert.equal(stored[0].author, 'Claude Code');
  assert.deepEqual(store.comments(other), []);

  const read = await ok('kaiju_get_comments', { id: feature });
  assert.deepEqual(read.map((c: any) => [c.id, c.author, c.body]), [[added.id, 'Claude Code', body]]);
  assert.deepEqual(await ok('kaiju_get_comments', { id: other }), []);
});

test('MCP suggest link: saved unconfirmed, with the reason kept as its note', async (t) => {
  const { store, connect, project, add } = await planner(t);
  const pid = project('P');
  const from = add(pid, 'feature', { name: 'Export' });
  const to = add(pid, 'feature', { name: 'Search' });
  const reason = 'Export lists what Search finds.';

  // Even an admin token only suggests: confirming is a separate tool.
  for (const [scope, type] of [['manager', 'depends_on'], ['admin', 'related']] as const) {
    const answer = await connect(scope).ok('kaiju_suggest_link', { project_id: pid, from_id: from, to_id: to, type, reason });
    const link = store.links(pid).find((l) => l.type === type)!;
    assert.ok(link, scope);
    assert.equal(link.id, answer.id);
    assert.equal(link.from_id, from);
    assert.equal(link.to_id, to);
    assert.equal(link.note, reason);
    assert.equal(link.confirmed, false, `${scope}: a suggestion waits for the owner`);
    assert.equal(link.source, 'ai', scope);
  }
});

test('MCP delete, list trash and restore: the record and its comment come back', async (t) => {
  const { store, connect, project, add } = await planner(t);
  const pid = project('P');
  const feature = add(pid, 'feature', { name: 'Search', description: 'Find a plan by name.' });
  const comment = store.addComment(feature, 'Keep this note.');
  const before = store.get(feature);
  const { ok } = connect('manager');

  const deleted = await ok('kaiju_delete_item', { id: feature, reason: 'Added twice by mistake' });
  assert.throws(() => store.get(feature));
  assert.deepEqual(store.comments(feature), []);
  assert.deepEqual(store.trash(pid).map((x) => [x.id, x.entity_id, x.reason, x.deleted_by]), [[deleted.trash_id, feature, 'Added twice by mistake', 'Claude Code']]);

  // Something deleted in another project: listed without a project, left out when one is named.
  const elsewhere = project('Other');
  const otherTrash = store.remove(add(elsewhere, 'feature', { name: 'Elsewhere' }), false);
  const listed = await ok('kaiju_list_trash', { project_id: pid });
  assert.deepEqual(listed.map((x: any) => [x.id, x.entity_id, x.title, x.reason]), [[deleted.trash_id, feature, 'Search', 'Added twice by mistake']]);
  const all = await ok('kaiju_list_trash', {});
  assert.deepEqual(all.map((x: any) => x.id).sort(), [deleted.trash_id, otherTrash].sort());

  const restored = await ok('kaiju_restore', { trash_id: listed[0].id });
  assert.equal(restored.id, feature);
  const after = store.get(feature);
  assert.deepEqual([after.title, after.status, after.data], [before.title, before.status, before.data]);
  assert.deepEqual(store.comments(feature).map((c) => [c.id, c.author, c.body]), [[comment.id, comment.author, 'Keep this note.']]);
  assert.deepEqual(store.trash(pid), []);
});

test('MCP get design: the spec names the pages of that component only', async (t) => {
  const { connect, project, add } = await planner(t);
  const pid = project('P');
  const part = add(pid, 'part', { name: 'Notch panel' });
  const other = add(pid, 'part', { name: 'Settings window' });
  const page = add(pid, 'page', { name: 'Battery overview', part_id: part, elements: JSON.stringify([newEl('button')]) });
  add(pid, 'page', { name: 'Account details', part_id: other, elements: '[]' });

  const design = await connect('manager').ok('kaiju_get_design', { part_id: part });
  assert.match(design.markdown, /^## Page .*Battery overview/m);
  assert.match(design.markdown, /Notch panel/);
  assert.doesNotMatch(design.markdown, /Account details/);
  assert.deepEqual(design.pages, [{ id: page, name: 'Battery overview' }]);
});

test('MCP with a drafts token: commenting and restoring are refused, naming the level needed', async (t) => {
  const { store, connect, project, add } = await planner(t);
  const pid = project('P');
  const feature = add(pid, 'feature', { name: 'Search' });
  const gone = add(pid, 'feature', { name: 'Export' });
  const trashId = store.remove(gone, false);
  const { tool } = connect('drafts');

  for (const [name, args] of [['kaiju_add_comment', { id: feature, body: 'Let me in.' }], ['kaiju_restore', { trash_id: trashId }]] as const) {
    const r = await tool(name, args);
    assert.ok(r.err, name);
    assert.match(r.text, /this needs "manager"/, name);
    assert.match(r.text, /"needs_scope":"manager"/, name);
  }
  assert.deepEqual(store.comments(feature), []);
  assert.throws(() => store.get(gone));
  assert.deepEqual(store.trash(pid).map((x) => x.id), [trashId]);
});
