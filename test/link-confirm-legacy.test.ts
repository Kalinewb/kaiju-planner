// A connector downloaded before suggestions carried a 'source' posts a relationship with neither 'source' nor 'confirmed'.
// With any token that must be saved as a possible relationship. Only an explicit confirmed: true from an admin or full token,
// kaiju_confirm_link, or you in the app make one count as agreed.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const SCOPES = ['drafts', 'manager', 'admin', 'full'] as const;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-legacy-link-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string) => {
    const { token } = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  /** A fresh pair of features each time, so no relationship is a duplicate of an earlier one. */
  let n = 0;
  const ends = () => ({ project_id: pid, from_id: store.create({ kind: 'feature', project_id: pid, data: { name: `From ${++n}` } }).id, to_id: store.create({ kind: 'feature', project_id: pid, data: { name: `To ${n}` } }).id });
  const stored = (id: string) => db.prepare('SELECT confirmed, source FROM links WHERE id = ?').get(id) as { confirmed: number; source: string };
  const lastHistory = () => db.prepare('SELECT summary, actor FROM history ORDER BY rowid DESC LIMIT 1').get() as { summary: string; actor: string };
  return { owner, mkToken, ends, stored, lastHistory };
}

test('an older connector\'s body (no source, no confirmed) is saved as possible with every token level', async () => {
  const { mkToken, ends, stored, lastHistory } = await setup();
  for (const scope of SCOPES) {
    const as = await mkToken(scope);
    for (const extra of [{}, { note: 'Sending needs recipients' }, { source: 'user' }]) {
      const what = `${scope} ${JSON.stringify(extra)}`;
      const r = await as('POST', '/api/links', { ...ends(), type: 'depends_on', ...extra });
      assert.equal(r.status, 201, what);
      assert.equal(r.json.confirmed, false, what);
      assert.equal(stored(r.json.id).confirmed, 0, what);
      assert.match(lastHistory().summary, /^Possible link: /, what);
      assert.equal(lastHistory().actor, 'Claude Code', what);
    }
  }
});

test('anything short of confirmed: true from a token stays possible', async () => {
  const { mkToken, ends, stored } = await setup();
  for (const scope of SCOPES) {
    const as = await mkToken(scope);
    for (const confirmed of [false, null, 'true', 1, 'yes', {}, [true]]) {
      const what = `${scope} ${JSON.stringify(confirmed)}`;
      const r = await as('POST', '/api/links', { ...ends(), type: 'related', confirmed });
      assert.equal(r.status, 201, what);
      assert.equal(r.json.confirmed, false, what);
      assert.equal(stored(r.json.id).confirmed, 0, what);
    }
  }
});

test('confirmed: true confirms with an admin or full token, and never with a drafts or manager token or a suggestion', async () => {
  const { mkToken, ends, stored, lastHistory } = await setup();
  for (const scope of SCOPES) {
    const as = await mkToken(scope);
    const strong = scope === 'admin' || scope === 'full';
    for (const source of [undefined, 'user']) {
      const what = `${scope} source=${source}`;
      const r = await as('POST', '/api/links', { ...ends(), type: 'depends_on', confirmed: true, source });
      assert.equal(r.status, 201, what);
      assert.equal(r.json.confirmed, strong, what);
      assert.equal(stored(r.json.id).confirmed, strong ? 1 : 0, what);
      assert.match(lastHistory().summary, strong ? /^Linked: / : /^Possible link: /, what);
    }
    // What kaiju_suggest_link sends is a suggestion, whatever else the body says.
    const s = await as('POST', '/api/links', { ...ends(), type: 'depends_on', confirmed: true, source: 'ai' });
    assert.equal(s.status, 201, scope);
    assert.equal(s.json.confirmed, false, scope);
    assert.equal(stored(s.json.id).source, 'ai', scope);
  }
});

test('an admin or full token still confirms a possible relationship on the confirm route', async () => {
  const { mkToken, ends, stored } = await setup();
  for (const scope of ['admin', 'full']) {
    const as = await mkToken(scope);
    const l = (await as('POST', '/api/links', { ...ends(), type: 'depends_on' })).json;
    assert.equal(l.confirmed, false, scope);
    assert.equal((await as('POST', `/api/links/${l.id}/confirm`, {})).status, 200, scope);
    assert.equal(stored(l.id).confirmed, 1, scope);
  }
});

test('in the app, you still make confirmed relationships unless you say otherwise', async () => {
  const { owner, ends, stored, lastHistory } = await setup();
  const plain = await owner('POST', '/api/links', { ...ends(), type: 'depends_on' });
  assert.equal(plain.status, 201);
  assert.equal(plain.json.confirmed, true);
  assert.equal(stored(plain.json.id).confirmed, 1);
  assert.equal(lastHistory().actor, 'You');
  const said = await owner('POST', '/api/links', { ...ends(), type: 'related', confirmed: true });
  assert.equal(said.json.confirmed, true);
  const no = await owner('POST', '/api/links', { ...ends(), type: 'related', confirmed: false });
  assert.equal(no.json.confirmed, false);
  const ai = await owner('POST', '/api/links', { ...ends(), type: 'related', source: 'ai' });
  assert.equal(ai.json.confirmed, false);
});

test('through the connector, kaiju_suggest_link saves a possible link and kaiju_confirm_link confirms it', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const tokens = new ApiTokens(db);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-legacy-link-home-'));
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  const { token } = tokens.create('full agent', 'full');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token } });
  t.after(() => { child.kill(); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let n = 0;
  const tool = async (name: string, args: unknown) => {
    const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    for (let k = 0; k < 200; k++) {
      const m = lines.find((x) => x.id === id);
      if (m) { assert.ok(!m.result.isError, `${name}: ${m.result.content[0].text}`); return JSON.parse(m.result.content[0].text); }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('no reply to ' + name);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const [a, b] = ['Search', 'Login'].map((name) => store.create({ kind: 'feature', project_id: pid, data: { name } }).id);
  const l = await tool('kaiju_suggest_link', { project_id: pid, from_id: a, to_id: b, type: 'depends_on', reason: 'Search needs a signed-in user' });
  assert.equal(l.confirmed, false);
  assert.equal(store.links(pid)[0].confirmed, false);
  await tool('kaiju_confirm_link', { link_id: l.id });
  assert.equal(store.links(pid)[0].confirmed, true);
});
