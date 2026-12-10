// The owner's "Needs clarification" and "Not decided" marks are the owner's own notes: drafts and manager tokens may add
// a mark to an unmarked field, but only the owner's login, or an admin or full token, may clear or change one.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-flags-')); temps.push(dir);
  const app = createApp({ store, auth, trustProxy: true, filesDir: join(dir, 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const as = async (who: string) => {
    if (who === 'owner') return owner;
    const t = (await owner('POST', '/api/tokens', { name: `${who} bot`, scope: who })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` });
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  // An unapproved feature on which the owner marked two fields
  const marked = () => store.create({ kind: 'feature', project_id: pid, data: { name: `Search ${Math.random()}` }, flags: { description: 'clarify', problem: 'undecided' } }).id;
  const row = (id: string) => JSON.stringify(db.prepare('SELECT * FROM entities WHERE id = ?').get(id));
  const historyCount = () => (db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number }).n;
  return { db, store, pid, as, marked, row, historyCount };
}

test('reproduction: a drafts token sending {flags:{description:null}} no longer removes the owner\'s mark', async () => {
  const { store, as, marked, row, historyCount } = await setup();
  const drafts = await as('drafts');
  const id = marked(); const before = row(id); const h = historyCount();
  const r = await drafts('PATCH', `/api/entities/${id}`, { flags: { description: null } });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Nothing was changed/);
  assert.match(r.json.error, /only you \(or an "admin" or "full" token\) can clear or change it, in the app/);
  assert.match(r.json.error, /Description \(Needs clarification\)/);
  assert.deepEqual(r.json.protectedFlags, ['description']);
  assert.equal(row(id), before, 'the record is untouched');
  assert.equal(historyCount(), h, 'no history line');
  assert.deepEqual(store.get(id).flags, { description: 'clarify', problem: 'undecided' });
});

for (const who of ['drafts', 'manager', 'admin', 'full', 'owner']) {
  const limited = who === 'drafts' || who === 'manager';
  test(`${who}: removing a mark ${limited ? 'is refused' : 'works'}`, async () => {
    const { store, as, marked, row } = await setup();
    const send = await as(who);
    for (const off of [null, '', false]) {
      const id = marked(); const before = row(id);
      const r = await send('PATCH', `/api/entities/${id}`, { flags: { problem: off } });
      if (limited) {
        assert.equal(r.status, 409, `${JSON.stringify(off)} is refused`);
        assert.match(r.json.error, /Problem it solves \(Not decided\)/);
        assert.equal(row(id), before);
      } else {
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.deepEqual(store.get(id).flags, { description: 'clarify' });
      }
    }
  });
  test(`${who}: changing a mark ${limited ? 'is refused' : 'works'}`, async () => {
    const { store, as, marked, row } = await setup();
    const send = await as(who);
    const id = marked(); const before = row(id);
    const r = await send('PATCH', `/api/entities/${id}`, { flags: { description: 'undecided' } });
    if (limited) {
      assert.equal(r.status, 409);
      assert.deepEqual(r.json.protectedFlags, ['description']);
      assert.equal(row(id), before);
    } else {
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(store.get(id).flags, { description: 'undecided', problem: 'undecided' });
    }
  });
  test(`${who}: adding a mark to an unmarked field works, and so does resending a mark unchanged`, async () => {
    const { store, as, marked } = await setup();
    const send = await as(who);
    const id = marked();
    const r = await send('PATCH', `/api/entities/${id}`, { flags: { users: 'clarify', description: 'clarify' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(store.get(id).flags, { description: 'clarify', problem: 'undecided', users: 'clarify' });
  });
}

test('a mixed data-and-flags request from a drafts or manager token saves nothing when refused', async () => {
  const { store, as, marked, row, historyCount } = await setup();
  for (const who of ['drafts', 'manager']) {
    const send = await as(who);
    const id = marked(); const before = row(id); const h = historyCount();
    const r = await send('PATCH', `/api/entities/${id}`, { data: { behavior: 'Type and see results' }, flags: { users: 'clarify', description: null } });
    assert.equal(r.status, 409);
    assert.equal(row(id), before, `${who}: neither the field nor the new mark was saved`);
    assert.equal(historyCount(), h);
    assert.equal(store.get(id).data.behavior, undefined);
  }
});

test('drafts and manager tokens can still edit fields of a marked record, and the marks stay', async () => {
  const { store, as, marked } = await setup();
  for (const who of ['drafts', 'manager']) {
    const send = await as(who);
    const id = marked();
    const r = await send('PATCH', `/api/entities/${id}`, { data: { description: 'Find anything fast', behavior: 'Type and see results' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(store.get(id).data.description, 'Find anything fast');
    assert.deepEqual(store.get(id).flags, { description: 'clarify', problem: 'undecided' });
  }
});

test('bulk import with a drafts token leaves an existing record\'s marks alone', async () => {
  const { store, pid, as, marked, row } = await setup();
  const drafts = await as('drafts');
  const id = marked(); const before = row(id);
  const name = store.get(id).title;
  const r = await drafts('POST', '/api/bulk', { project_id: pid, features: [{ name, description: 'Other', flags: { description: null } }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.skipped.map((s: any) => s.title), [name]);
  assert.equal(row(id), before);
});

test('MCP kaiju_update_item with a drafts token edits fields but cannot clear a mark', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const tokens = new ApiTokens(db);
  const app = createApp({ store, auth });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: tokens.create('loop', 'drafts').token });
  t.after(() => { kill(); });
  const tool = async (name: string, args: unknown) => { const m = await call('tools/call', { name, arguments: args }); return { err: !!m.result.isError, text: m.result.content[0].text as string }; };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search' }, flags: { description: 'clarify' } }).id;
  // Flags sent beside "id" are refused by the connector, so nothing reaches the planner
  const refused = await tool('kaiju_update_item', { id, data: {}, flags: { description: null } });
  assert.ok(refused.err);
  assert.match(refused.text, /Nothing was saved/);
  // Flags hidden inside "data" are not a field, so they are not saved and the mark stays
  const r = await tool('kaiju_update_item', { id, data: { problem: 'Slow to find things', flags: { description: null } } });
  assert.ok(!r.err, r.text);
  assert.equal(store.get(id).data.problem, 'Slow to find things');
  assert.deepEqual(store.get(id).flags, { description: 'clarify' });
});
