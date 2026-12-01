// POST /api/bulk with a "dry_run" that is not true or false. A preview sent as text must never become a real import.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
type Call = (m: string, p: string, b?: unknown) => Promise<{ status: number; json: any; text: string }>;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner: Call = (m, p, b) => call(m, p, b, { cookie });
  const as = async (scope: string): Promise<Call> => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json.token as string;
    return (m, p, b) => call(m, p, b, { authorization: `Bearer ${t}` });
  };
  return { db, store, owner, as };
}

// Every row an import can add.
const rows = (db: ReturnType<typeof openDb>) =>
  Object.fromEntries(['entities', 'links', 'history'].map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));

// Records and a relationship, so that a real import adds rows to all three tables.
const CONTENT = {
  parts: [{ name: 'Core' }],
  features: [{ name: 'Search', part: 'Core' }, { name: 'Export', part: 'Core' }],
  links: [{ from: 'Export', to: 'Search', type: 'depends_on' }],
};

const targets = (store: Store) => [
  { project: { name: 'Shop' } },
  { project_id: store.create({ kind: 'project', data: { name: 'Existing' } }).id },
];

const BAD: unknown[] = ['true', 'false', 1, 0, '', {}, []];
const LEVELS = ['owner', 'drafts', 'manager', 'admin', 'full'] as const;

for (const level of LEVELS) {
  const label = level === 'owner' ? 'the owner\'s login' : `a "${level}" token`;

  test(`a dry_run that is not true or false is refused and saves nothing, with ${label}`, async () => {
    const { db, store, owner, as } = await setup();
    const who = level === 'owner' ? owner : await as(level);
    for (const target of targets(store)) {
      const before = rows(db);
      for (const dry_run of BAD) {
        const what = `${JSON.stringify(dry_run)} with ${Object.keys(target)[0]}`;
        const r = await who('POST', '/api/bulk', { ...target, ...CONTENT, dry_run });
        assert.equal(r.status, 400, `${what}: ${r.text}`);
        assert.match(r.json.error, /"dry_run" must be true or false, without quotes/, what);
        assert.match(r.json.error, /Nothing was saved/, what);
        assert.deepEqual(rows(db), before, what);
      }
    }
  });

  test(`dry_run true previews; false, null and missing import, with ${label}`, async () => {
    for (const dry_run of [true, false, null, undefined]) {
      const { db, store, owner, as } = await setup();
      const who = level === 'owner' ? owner : await as(level);
      for (const target of targets(store)) {
        const what = `${String(dry_run)} with ${Object.keys(target)[0]}`;
        const before = rows(db);
        const r = await who('POST', '/api/bulk', { ...target, ...CONTENT, dry_run }); // undefined is left out of the JSON
        assert.equal(r.status, 200, `${what}: ${r.text}`);
        assert.equal(r.json.dry_run, dry_run === true, what);
        assert.equal(r.json.created.filter((c: any) => c.kind === 'feature').length, 2, what);
        const after = rows(db);
        if (dry_run === true) assert.deepEqual(after, before, what);
        else {
          for (const t of ['entities', 'links', 'history']) assert.ok(after[t] > before[t], `${what}: ${t}`);
          assert.equal(store.list({ project_id: r.json.project_id, kind: 'feature' }).length, 2, what);
        }
      }
    }
  });
}

test('through the Claude Code connector, dry_run sent as text is an error and saves nothing', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const { token } = new ApiTokens(db).create('mcp test');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: url, KAIJU_TOKEN: token } });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const rpc = async (id: number, method: string, params?: unknown) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let n = 0; n < 200; n++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('no reply to ' + method);
  };
  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const before = rows(db);
    const r = (await rpc(2, 'tools/call', { name: 'kaiju_bulk_import', arguments: { project: { name: 'From MCP' }, ...CONTENT, dry_run: 'true' } })).result;
    assert.equal(!!r.isError, true, r.content[0].text);
    assert.match(r.content[0].text, /must be true or false, without quotes/);
    assert.match(r.content[0].text, /Nothing was saved/);
    assert.deepEqual(rows(db), before);
  } finally { child.kill(); server.close(); }
});
