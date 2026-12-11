// Issues and technical debt items have a priority of their own, with a short reason. It starts as "Not set", never moves
// the severity (nor the other way round), Claude Code can set it without anything waiting for the owner, and the
// owner's own choice and reason are not replaced by a drafts or manager token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES, type TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';
import { mcpClient } from './mcp-client.ts';

const PRIORITIES = ['Not set', 'Low', 'Medium', 'High', 'Critical'];

/** A running planner with one project, and a connector for it using a token of the given power level. */
async function planner(t: test.TestContext, scope: TokenScope = 'drafts') {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = mkdtempSync(join(tmpdir(), 'kaiju-priority-'));
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); rmSync(home, { recursive: true, force: true }); });
  const raw = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    return { refused: !!m.result.isError, text: m.result.content[0].text as string };
  };
  const tool = async (name: string, args: unknown) => {
    const r = await raw(name, args);
    assert.ok(!r.refused, r.text); return JSON.parse(r.text);
  };
  const pid = store.create({ kind: 'project', data: { name: 'Shed' } }).id;
  return { store, pid, tool, raw };
}

test('issues and debt items have Priority and a reason, next to "How bad is it?"', () => {
  for (const kind of ['issue', 'debt']) {
    const f = KINDS[kind].fields.find((x) => x.key === 'priority')!;
    assert.equal(f.label, 'Priority', kind);
    assert.deepEqual(f.options, PRIORITIES, kind);
    const why = KINDS[kind].fields.find((x) => x.key === 'priority_why')!;
    assert.equal(why.type, 'text', kind);
    assert.ok(!f.advanced && !why.advanced, `${kind}: both are on the form without unfolding anything`);
  }
  const keys = KINDS.issue.fields.map((f) => f.key);
  assert.deepEqual(keys.slice(keys.indexOf('severity'), keys.indexOf('severity') + 3), ['severity', 'priority', 'priority_why']);
});

test('priority starts as Not set, and neither priority nor severity changes the other', async (t) => {
  const { store, pid, tool } = await planner(t);
  const old = store.create({ kind: 'issue', project_id: pid, data: { name: 'Door sticks', severity: 'High' } });
  assert.equal(old.data.priority, undefined, 'nothing is written into a record that was not given one');
  const [row] = await tool('kaiju_list_issues', { project_id: pid });
  assert.deepEqual([row.priority, row.priority_why, row.priority_why_written_by], ['Not set', '', null]);
  assert.match((await tool('kaiju_issues_brief', { project_id: pid })).markdown, /\*\*Priority:\*\* Not set/);

  const ranked = store.update(old.id, { data: { priority: 'Low', priority_why: 'Only in winter.' } });
  assert.equal(ranked.data.severity, 'High');
  const worse = store.update(old.id, { data: { severity: 'Blocker' } });
  assert.deepEqual([worse.data.priority, worse.data.priority_why], ['Low', 'Only in winter.']);
});

for (const scope of TOKEN_SCOPES) {
  test(`a ${scope} token sets and changes a priority with its reason, and nothing waits under Needs you`, async (t) => {
    const { store, pid, tool } = await planner(t, scope);
    const mine = store.create({ kind: 'issue', project_id: pid, data: { name: 'Door sticks', severity: 'High' } }).id;
    const debt = (await tool('kaiju_add_item', { project_id: pid, kind: 'debt', data: { name: 'Old hinge', priority: 'Medium', priority_why: 'It will rust.' } })).id;
    const added = (await tool('kaiju_add_item', { project_id: pid, kind: 'issue', data: { name: 'Roof leaks', priority: 'Critical', priority_why: 'Water gets in.' } })).id;
    assert.deepEqual([store.get(debt).data.priority, store.get(debt).prov.priority_why], ['Medium', 'ai']);
    assert.equal(store.get(added).data.severity, undefined);

    await tool('kaiju_update_item', { id: mine, data: { priority: 'Low', priority_why: 'Rarely used.' } });
    await tool('kaiju_update_item', { id: mine, data: { priority: 'High', priority_why: 'Used daily now.' } });
    const saved = store.get(mine);
    assert.deepEqual([saved.data.priority, saved.data.priority_why, saved.data.severity], ['High', 'Used daily now.', 'High']);
    assert.deepEqual([saved.prov.priority, saved.prov.priority_why], ['ai', 'ai']);

    const needs = await tool('kaiju_needs_you', { project_id: pid });
    // The project itself is a draft waiting for approval; nothing else is listed.
    assert.deepEqual([...needs.decide, ...needs.drafts, ...needs.retest].map((r) => r.kind), ['project']);

    const rows = await tool('kaiju_list_issues', { project_id: pid }) as Record<string, unknown>[];
    const row = rows.find((r) => r.id === mine)!;
    assert.deepEqual([row.priority, row.priority_why, row.priority_why_written_by], ['High', 'Used daily now.', 'Claude']);
    const { markdown } = await tool('kaiju_issues_brief', { project_id: pid });
    assert.match(markdown, /\*\*Priority:\*\* High\n- \*\*Why this priority \(from Claude\):\*\* Used daily now\./);
  });
}

for (const scope of ['drafts', 'manager'] as const) {
  test(`a ${scope} token cannot replace the priority or the reason the owner wrote`, async (t) => {
    const { store, pid, tool, raw } = await planner(t, scope);
    const id = store.create({ kind: 'issue', project_id: pid, data: { name: 'Door sticks' } }).id;
    store.update(id, { data: { priority_why: 'Visitors see it.' } });
    // The reason is the owner's; the priority is still empty, so Claude may fill it.
    await tool('kaiju_update_item', { id, data: { priority: 'High' } });
    const refused = await raw('kaiju_update_item', { id, data: { priority_why: 'Something else.' } });
    assert.ok(refused.refused);
    assert.match(refused.text, /Why this priority\?/);
    assert.equal(store.get(id).data.priority_why, 'Visitors see it.');
    assert.equal((await tool('kaiju_list_issues', { project_id: pid }))[0].priority_why_written_by, 'owner');
    assert.match((await tool('kaiju_issues_brief', { project_id: pid })).markdown, /\(from the owner\):\*\* Visitors see it\./);

    store.update(id, { data: { priority: 'Low' } });
    assert.ok((await raw('kaiju_update_item', { id, data: { priority: 'Critical' } })).refused);
    assert.equal(store.get(id).data.priority, 'Low');
  });
}

test('a priority that is not on the list is refused in plain words, and nothing is saved', async (t) => {
  const { store, pid, raw, tool } = await planner(t);
  const id = (await tool('kaiju_add_item', { project_id: pid, kind: 'issue', data: { name: 'Door sticks' } })).id;
  for (const [name, args] of [
    ['kaiju_update_item', { id, data: { priority: 'Urgent' } }],
    ['kaiju_add_item', { project_id: pid, kind: 'debt', data: { name: 'Old hinge', priority: 'high' } }],
  ] as const) {
    const r = await raw(name, args);
    assert.ok(r.refused, name);
    assert.match(r.text, /is not a priority, so nothing was saved\. Use one of: Not set, Low, Medium, High, Critical\./);
  }
  assert.equal(store.get(id).data.priority, undefined);
  assert.equal(store.list({ project_id: pid, kind: 'debt' }).length, 0);
});

test('export and import keep the priority, its reason and who wrote it', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'Shed' } }).id;
  for (const kind of ['issue', 'debt'])
    store.create({ kind, project_id: pid, data: { name: `Ranked ${kind}`, priority: 'Critical', priority_why: 'Water gets in.' }, prov: { priority: 'ai', priority_why: 'user' } });
  const other = new Store(openDb(':memory:'));
  other.import(JSON.parse(JSON.stringify(store.export())));
  for (const kind of ['issue', 'debt']) {
    const [e] = other.list({ kind });
    assert.deepEqual([e.data.priority, e.data.priority_why], ['Critical', 'Water gets in.'], kind);
    assert.deepEqual([e.prov.priority, e.prov.priority_why], ['ai', 'user'], kind);
  }
});
