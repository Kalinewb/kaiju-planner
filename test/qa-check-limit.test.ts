// A QA checklist holds at most 300 checks. One more is refused in plain words and nothing is changed,
// whether it comes from the HTTP API or from the Claude Code connector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const REFUSAL = 'A checklist can have at most 300 checks.';
const texts = (n: number) => Array.from({ length: n }, (_, i) => `Check number ${i + 1}`);
const checks = (n: number) => JSON.stringify(texts(n).map((text, i) => ({ id: `c${i + 1}`, text, state: 'todo', note: '' })));

async function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, json: await res.json() as any };
  };
  assert.equal((await call('POST', '/api/auth/login', { password: 'correct horse battery' })).status, 200);
  const pid = store.create({ kind: 'project', data: { name: 'Demo' } }).id;
  const add = (n: number) => call('POST', '/api/entities', { kind: 'qa', project_id: pid, data: { name: 'Release checks', items: checks(n) } });
  return { call, add, store, auth, db, pid };
}

test('a new checklist with 301 checks is refused in plain words and not created', async () => {
  const { add, store } = await setup();
  const r = await add(301);
  assert.equal(r.status, 400);
  assert.equal(r.json.error, REFUSAL);
  assert.equal(store.list({ kind: 'qa' }).length, 0);
});

test('a new checklist with exactly 300 checks is kept whole', async () => {
  const { add, store } = await setup();
  const r = await add(300);
  assert.equal(r.status, 201);
  assert.equal(store.get(r.json.id).data.items, checks(300));
});

test('growing a stored checklist from 300 to 301 checks is refused and changes nothing', async () => {
  const { call, add, store } = await setup();
  const { id } = (await add(300)).json;
  const before = store.get(id);
  const r = await call('PATCH', `/api/entities/${id}`, { data: { name: 'Renamed', items: checks(301) } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, REFUSAL);
  assert.deepEqual(store.get(id), before);
});

test('the connector tells the caller about the limit when adding or updating a checklist', async () => {
  const { store, auth, db, pid } = await setup();
  const { token } = new ApiTokens(db).create('mcp test');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const { call, kill } = mcpClient({ KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  const tool = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    return { err: !!m.result.isError, text: m.result.content[0].text as string };
  };
  const importList = (name: string, n: number) => tool('kaiju_bulk_import', { project_id: pid, qa: [{ name, items: texts(n) }] });
  try {
    const tooMany = await importList('Too long', 301);
    assert.ok(tooMany.err, tooMany.text);
    assert.ok(tooMany.text.includes(REFUSAL), tooMany.text);

    const added = await tool('kaiju_add_item', { project_id: pid, kind: 'qa', data: { name: 'Also too long', items: checks(301) } });
    assert.ok(added.err, added.text);
    assert.ok(added.text.includes(REFUSAL), added.text);
    assert.equal(store.list({ kind: 'qa' }).length, 0);

    // Claude's own checklist, so that the update is refused for its length and not for overwriting the owner's text
    const full = await importList('Full', 300);
    assert.ok(!full.err, full.text);
    const [list] = store.list({ kind: 'qa' });
    assert.equal(JSON.parse(list.data.items).length, 300);
    const grown = await tool('kaiju_update_item', { id: list.id, data: { items: checks(301) } });
    assert.ok(grown.err, grown.text);
    assert.ok(grown.text.includes(REFUSAL), grown.text);
    assert.deepEqual(store.get(list.id), list);
  } finally { kill(); server.close(); }
});
