// kaiju_add_item / kaiju_update_item: fields sent beside "id" or "kind" are refused with a plain error, before anything is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const app = createApp({ store, auth });
  const requests: string[] = [];
  const server = serve({ fetch: (req, env) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return app.fetch(req, env); }, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: tokens.create('loop', 'drafts').token } });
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
  return { store, db, requests, tool };
}

const rows = (db: any) => ({
  entities: JSON.stringify(db.prepare('SELECT * FROM entities ORDER BY id').all()),
  history: (db.prepare('SELECT COUNT(*) AS n FROM history').get() as any).n,
});
const writes = (requests: string[]) => requests.filter((r) => !r.startsWith('GET '));

test('kaiju_update_item: a field beside "id" is refused, naming it, and nothing changes', async (t) => {
  const { store, db, requests, tool } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search' } }).id;
  const before = rows(db); requests.length = 0;
  for (const args of [{ id, problem: 'Slow' }, { id, data: {}, problem: 'Slow', behavior: 'Fast' }, { id, data: null, problem: 'Slow' }]) {
    const r = await tool('kaiju_update_item', args);
    assert.ok(r.err, 'answers with an error');
    assert.match(r.text, /Nothing was saved/);
    assert.match(r.text, /"problem"/);
    assert.match(r.text, /inside "data"/);
  }
  assert.match((await tool('kaiju_update_item', { id, data: {}, problem: 'Slow', behavior: 'Fast' })).text, /"problem", "behavior"/);
  assert.deepEqual(writes(requests), [], 'no write reached the planner');
  assert.deepEqual(rows(db), before, 'no row or history entry changed');
});

test('kaiju_add_item: fields beside "kind" are refused, naming them, and no draft is added', async (t) => {
  const { store, db, requests, tool } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const before = rows(db); requests.length = 0;
  for (const args of [{ project_id: pid, kind: 'feature', name: 'Search' }, { project_id: pid, kind: 'feature', data: {}, name: 'Search', problem: 'Slow' }]) {
    const r = await tool('kaiju_add_item', args);
    assert.ok(r.err);
    assert.match(r.text, /Nothing was saved/);
    assert.match(r.text, /"name"/);
    assert.match(r.text, /inside "data"/);
  }
  assert.deepEqual(writes(requests), []);
  assert.deepEqual(rows(db), before, 'no "Untitled" draft');
  assert.equal(store.list({ project_id: pid, kind: 'feature' }).length, 0);
});

test('a proper "data" object still works, also with an unknown argument beside it', async (t) => {
  const { store, requests, tool } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const added = await tool('kaiju_add_item', { project_id: pid, kind: 'feature', data: { name: 'Search' } });
  assert.ok(!added.err, added.text);
  const id = JSON.parse(added.text).id;
  const upd = await tool('kaiju_update_item', { id, data: { problem: 'Slow' } });
  assert.ok(!upd.err, upd.text);
  assert.equal(store.get(id).data.problem, 'Slow');
  const extra = await tool('kaiju_update_item', { id, data: { behavior: 'Fast' }, stray: 'x' });
  assert.ok(!extra.err, extra.text);
  assert.ok(writes(requests).length >= 3);
});

test('an empty "data" with no other argument is left to the planner as before', async (t) => {
  const { store, requests, tool } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const id = store.create({ kind: 'feature', project_id: pid, data: { name: 'Search' } }).id;
  requests.length = 0;
  const r = await tool('kaiju_update_item', { id, data: {} });
  assert.ok(!/Nothing was saved\. "/.test(r.text), r.text);
  assert.ok(writes(requests).length >= 1, 'the call still reaches the planner');
});
