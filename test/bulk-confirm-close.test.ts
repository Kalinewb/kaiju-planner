// kaiju_confirm_link and kaiju_close_issue also take a list: one short line per entry, in order, the same power
// level and evidence note as before, and a refused entry does not hide the others. The single form is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES } from '../server/auth.ts';
import type { TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

async function planner(t: test.TestContext, scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create(`${scope} agent`, scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-bulk-confirm-home-'));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(home, { recursive: true, force: true }); });
  const tool = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    return { err: !!m.result.isError, text: m.result.content[0].text as string };
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const feature = (name: string) => store.create({ kind: 'feature', project_id: pid, data: { name } }).id;
  const issue = (name: string) => store.create({ kind: 'issue', project_id: pid, data: { name, problem: 'It breaks.' } }).id;
  const link = () => store.addLink({ project_id: pid, from_id: feature('A'), to_id: feature('B'), type: 'depends_on', source: 'ai', confirmed: false }).id;
  const confirmed = (id: string) => store.links(pid).find((l) => l.id === id)!.confirmed;
  const comments = (id: string) => store.comments(id).map((c) => c.body);
  return { store, call, tool, pid, issue, link, confirmed, comments };
}

const ADMIN_SCOPES = ['admin', 'full'];

test('both tools keep their argument names and list the new form in the schema and description', async (t) => {
  const p = await planner(t, 'admin');
  const tools = (await p.call('tools/list')).result.tools as { name: string; description: string; inputSchema: any }[];
  const close = tools.find((x) => x.name === 'kaiju_close_issue')!; const confirm = tools.find((x) => x.name === 'kaiju_confirm_link')!;
  assert.deepEqual(Object.keys(close.inputSchema.properties), ['id', 'verdict', 'note']);
  assert.deepEqual(close.inputSchema.required, ['id', 'verdict', 'note']);
  assert.deepEqual(Object.keys(confirm.inputSchema.properties), ['link_id']);
  assert.deepEqual(confirm.inputSchema.required, ['link_id']);
  for (const d of [close.description, confirm.description]) { assert.match(d, /at most 50/); assert.match(d, /admin or full token/); assert.match(d, /one short line per/); }
});

for (const scope of TOKEN_SCOPES) {
  const allowed = ADMIN_SCOPES.includes(scope);

  test(`${scope} token: one relationship is confirmed or refused as before`, async (t) => {
    const p = await planner(t, scope);
    const l = p.link();
    const r = await p.tool('kaiju_confirm_link', { link_id: l });
    assert.equal(r.err, !allowed, r.text);
    assert.equal(p.confirmed(l), allowed);
    if (!allowed) assert.match(r.text, /admin/);
  });

  test(`${scope} token: a list of relationships confirms ${allowed ? 'each' : 'none'} and answers one line per entry`, async (t) => {
    const p = await planner(t, scope);
    const [a, b, c] = [p.link(), p.link(), p.link()];
    const r = await p.tool('kaiju_confirm_link', { link_id: [a, b, c] });
    assert.ok(!r.err, r.text);
    const lines = r.text.split('\n');
    assert.equal(lines.length, 4);
    if (allowed) {
      assert.equal(lines[0], '3 of 3 done.');
      [a, b, c].forEach((id, i) => { assert.equal(lines[i + 1], `${i + 1}. ${id} done: confirmed.`); assert.equal(p.confirmed(id), true); });
    } else {
      assert.equal(lines[0], '0 of 3 done, 3 failed.');
      [a, b, c].forEach((id, i) => { assert.match(lines[i + 1], new RegExp(`^${i + 1}\\. ${id} failed: .*admin`)); assert.equal(p.confirmed(id), false); });
    }
  });

  test(`${scope} token: one issue is closed or refused as before, and the note is kept`, async (t) => {
    const p = await planner(t, scope);
    const i = p.issue('Crash');
    const r = await p.tool('kaiju_close_issue', { id: i, verdict: 'Verified', note: 'retested on 1.2.0' });
    assert.equal(r.err, !allowed, r.text);
    assert.equal(p.store.get(i).status, allowed ? 'Verified' : 'Open');
    if (allowed) assert.ok(p.comments(i).some((c) => c.includes('retested on 1.2.0')));
    else assert.match(r.text, /needs an "admin" or "full" token/);
  });

  test(`${scope} token: a list of issues is closed ${allowed ? 'one by one' : 'for none'}, with the shared note and an entry's own verdict`, async (t) => {
    const p = await planner(t, scope);
    const [a, b, c] = [p.issue('A'), p.issue('B'), p.issue('C')];
    const r = await p.tool('kaiju_close_issue', { id: [a, b, { id: c, verdict: "Won't fix", note: 'the owner decided so' }], verdict: 'Verified', note: 'retested on 1.2.0' });
    assert.ok(!r.err, r.text);
    const lines = r.text.split('\n');
    assert.equal(lines.length, 4);
    if (allowed) {
      assert.equal(lines[0], '3 of 3 done.');
      assert.equal(lines[1], `1. ${a} done: closed as Verified.`);
      assert.equal(lines[3], `3. ${c} done: closed as Won't fix.`);
      assert.deepEqual([a, b, c].map((id) => p.store.get(id).status), ['Verified', 'Verified', "Won't fix"]);
      assert.ok(p.comments(a).some((x) => x.includes('retested on 1.2.0')));
      assert.ok(p.comments(c).some((x) => x.includes('the owner decided so')));
    } else {
      assert.equal(lines[0], '0 of 3 done, 3 failed.');
      lines.slice(1).forEach((l) => assert.match(l, /failed: This token cannot do that\. .*needs an "admin" or "full" token/));
      assert.deepEqual([a, b, c].map((id) => p.store.get(id).status), ['Open', 'Open', 'Open']);
      assert.deepEqual([a, b, c].map((id) => p.comments(id)), [[], [], []]);
    }
  });
}

test('a relationship that cannot be confirmed is reported and the others still are, in order', async (t) => {
  const p = await planner(t, 'admin');
  const [a, b] = [p.link(), p.link()];
  const r = await p.tool('kaiju_confirm_link', { link_id: [a, 'no-such-link', 7, b] });
  assert.ok(!r.err, r.text);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '2 of 4 done, 2 failed.');
  assert.equal(lines[1], `1. ${a} done: confirmed.`);
  assert.match(lines[2], /^2\. no-such-link failed: That relationship was not found\./);
  assert.match(lines[3], /^3\. failed: this entry is not a relationship id/);
  assert.equal(lines[4], `4. ${b} done: confirmed.`);
  assert.equal(p.confirmed(a) && p.confirmed(b), true);
});

test('an issue that cannot be closed is reported and the others still are; the single form refuses it the same way', async (t) => {
  const p = await planner(t, 'admin');
  const [a, b] = [p.issue('A'), p.issue('B')];
  const feature = p.store.create({ kind: 'feature', project_id: p.pid, data: { name: 'F' } }).id;
  const r = await p.tool('kaiju_close_issue', { id: [a, feature, 'no-such-issue', {}, b], verdict: 'Verified', note: 'checked by hand' });
  assert.ok(!r.err, r.text);
  const lines = r.text.split('\n');
  assert.equal(lines[0], '2 of 5 done, 3 failed.');
  assert.equal(lines[1], `1. ${a} done: closed as Verified.`);
  assert.equal(lines[2], `2. ${feature} failed: That is not an issue.`);
  assert.match(lines[3], /^3\. no-such-issue failed: /);
  assert.match(lines[4], /^4\. failed: this entry is not an issue id or \{id, verdict, note\}/);
  assert.equal(lines[5], `5. ${b} done: closed as Verified.`);
  const single = await p.tool('kaiju_close_issue', { id: feature, verdict: 'Verified', note: 'checked by hand' });
  assert.ok(single.err); assert.equal(single.text, 'That is not an issue.');
});

test('the evidence note and the verdict are still required for every entry', async (t) => {
  const p = await planner(t, 'admin');
  const [a, b] = [p.issue('A'), p.issue('B')];
  const r = await p.tool('kaiju_close_issue', { id: [a, { id: b, note: 'ok' }], verdict: 'Verified', note: 'checked by hand' });
  const lines = r.text.split('\n');
  assert.equal(lines[0], '1 of 2 done, 1 failed.');
  assert.match(lines[2], /failed: Say why in "note" \(at least 3 characters\)\./);
  assert.equal(p.store.get(b).status, 'Open');
  const noNote = await p.tool('kaiju_close_issue', { id: [a], verdict: 'Verified' });
  assert.match(noNote.text, /failed: Say why in "note"/);
  const badVerdict = await p.tool('kaiju_close_issue', { id: [a], verdict: 'Fixed', note: 'checked by hand' });
  assert.match(badVerdict.text, /failed: verdict must be "Verified" or "Won't fix"/);
  assert.equal(p.store.get(a).status, 'Verified'); // only the first call above closed it
});

test('an empty list and a list of more than 50 are refused in plain words, and exactly 50 are accepted', async (t) => {
  const p = await planner(t, 'admin');
  for (const [name, key] of [['kaiju_confirm_link', 'link_id'], ['kaiju_close_issue', 'id']] as const) {
    const extra = name === 'kaiju_close_issue' ? { verdict: 'Verified', note: 'checked by hand' } : {};
    const empty = await p.tool(name, { [key]: [], ...extra });
    assert.ok(empty.err); assert.match(empty.text, /Give "(link_id|id)" as one/);
    const many = await p.tool(name, { [key]: Array.from({ length: 51 }, () => 'x'), ...extra });
    assert.ok(many.err); assert.match(many.text, /Too many entries \(51\): send at most 50 at a time.*Nothing was changed\./);
    const fifty = await p.tool(name, { [key]: Array.from({ length: 50 }, () => 'x'), ...extra });
    assert.ok(!fifty.err, fifty.text); assert.equal(fifty.text.split('\n')[0], '0 of 50 done, 50 failed.');
  }
});
