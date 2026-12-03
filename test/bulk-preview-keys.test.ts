// A preview asked for in another way (dryRun, dry-run, or on the document tool) must never become a real import.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function connect(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'full');
  const app = createApp({ store, auth });
  let bulkCalls = 0;
  const server = serve({
    fetch: (req: Request, ...env: any[]) => {
      if (req.method === 'POST' && new URL(req.url).pathname === '/api/bulk') bulkCalls++;
      return (app.fetch as any)(req, ...env);
    }, port: 0, hostname: '127.0.0.1',
  });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: url, KAIJU_TOKEN: token } });
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-preview-'));
  t.after(() => { child.kill(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let n = 0;
  const call = async (name: string, args: unknown) => {
    const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    for (let k = 0; k < 2400; k++) { const m = lines.find((x) => x.id === id); if (m) return m.result; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('no reply to ' + name);
  };
  const tool = async (name: string, args: unknown) => {
    const r = await call(name, args);
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const post = async (body: unknown) => {
    const r = await fetch(`${url}/api/bulk`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() as any };
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  // Every row an import can add.
  const rows = () => Object.fromEntries(['entities', 'links', 'history'].map((x) => [x, (db.prepare(`SELECT COUNT(*) AS n FROM ${x}`).get() as { n: number }).n]));
  const file = (name: string, text = '# Notes') => { const path = join(dir, name); writeFileSync(path, text); return { path }; };
  const docs = () => store.list({ project_id: pid, kind: 'doc' });
  return { call, tool, post, pid, rows, file, docs, bulkCalls: () => bulkCalls };
}

const KEYS = ['dryRun', 'dry-run'];
const VALUES: unknown[] = [true, false, 'true', 'false', 1, 0, null, ''];

test('POST /api/bulk refuses dryRun and dry-run, whatever the value, and writes nothing', async (t) => {
  const { post, pid, rows } = await connect(t);
  const before = rows();
  for (const target of [{ project_id: pid }, { project: { name: 'Shop' } }]) {
    for (const key of KEYS) for (const value of VALUES) for (const extra of [{}, { dry_run: true }, { dry_run: false }]) {
      const what = JSON.stringify({ ...target, [key]: value, ...extra });
      const r = await post({ ...target, features: [{ name: 'Search' }], [key]: value, ...extra });
      assert.equal(r.status, 400, what);
      assert.match(r.json.error, /Nothing was saved/, what);
      assert.ok(r.json.error.includes(`"${key}"`) && r.json.error.includes('"dry_run"'), r.json.error);
      assert.deepEqual(rows(), before, what);
    }
  }
});

test('kaiju_bulk_import refuses dryRun and dry-run and writes nothing; a normal call still imports', async (t) => {
  const { call, tool, pid, rows } = await connect(t);
  const before = rows();
  for (const key of KEYS) {
    const r = await call('kaiju_bulk_import', { project_id: pid, features: [{ name: 'Search' }], [key]: true });
    assert.equal(r.isError, true, key);
    assert.match(r.content[0].text, /Nothing was saved/);
    assert.deepEqual(rows(), before, key);
  }
  const done = await tool('kaiju_bulk_import', { project_id: pid, features: [{ name: 'Search' }] });
  assert.equal(done.created.length, 1);
  assert.ok(rows().entities > before.entities);
});

test('kaiju_import_documents refuses a misspelled or non-boolean preview before sending anything', async (t) => {
  const { call, pid, rows, file, bulkCalls } = await connect(t);
  const files = [file('notes.md')];
  const before = rows();
  const refused = async (args: object, message: RegExp) => {
    const what = JSON.stringify(args);
    const r = await call('kaiju_import_documents', { project_id: pid, files, ...args });
    assert.equal(r.isError, true, what);
    assert.match(r.content[0].text, /Nothing was saved/, what);
    assert.match(r.content[0].text, message, what);
    assert.deepEqual(rows(), before, what);
  };
  for (const key of KEYS) for (const value of [true, false, 'true', null]) await refused({ [key]: value }, /is not understood/);
  for (const dry_run of ['true', 'false', 1, 0, '', {}, []]) await refused({ dry_run }, /"dry_run" must be true or false, without quotes/);
  assert.equal(bulkCalls(), 0);
});

test('kaiju_import_documents with dry_run true reports what would be imported and saves nothing', async (t) => {
  const { tool, pid, rows, file, docs } = await connect(t);
  await tool('kaiju_import_documents', { project_id: pid, files: [file('old.md')] });
  const files = [file('old.md'), file('new.md'), file('picture.exe')];
  const before = rows();
  const r = await tool('kaiju_import_documents', { project_id: pid, files, dry_run: true });
  assert.deepEqual(rows(), before);
  assert.equal(r.dry_run, true);
  assert.match(r.message, /nothing was saved/);
  assert.deepEqual(r.created.map((c: any) => [c.title, c.id]), [['new', null]]);
  assert.equal(r.skipped.find((s: any) => s.title === 'old').reason, 'already exists. Not changed.');
  assert.match(r.skipped.find((s: any) => s.kind === 'file').reason, /only \.md, \.txt and \.html/);
  assert.equal(docs().length, 1);

  // With no readable file there is nothing to send, and the answer still says it was a preview.
  const none = await tool('kaiju_import_documents', { project_id: pid, files: [file('x.exe')], dry_run: true });
  assert.equal(none.dry_run, true);
  assert.deepEqual(rows(), before);
});

test('a preview sent in several requests saves nothing and counts a repeated title once, like the real import', async (t) => {
  const { tool, pid, rows, file, bulkCalls } = await connect(t);
  const files = Array.from({ length: 20 }, (_, i) => ({ ...file(`file-${i}.md`, 'x'.repeat(290_000)), title: i === 19 ? 'Doc 0' : `Doc ${i}` }));
  const before = rows();
  const seen = await tool('kaiju_import_documents', { project_id: pid, files, dry_run: true });
  assert.ok(bulkCalls() > 1);
  assert.deepEqual(rows(), before);
  const real = await tool('kaiju_import_documents', { project_id: pid, files });
  const summary = (r: any) => ({ created: r.created.map((c: any) => c.title), skipped: r.skipped });
  assert.deepEqual(summary(seen), summary(real));
  assert.equal(real.created.length, 19);
});

test('kaiju_import_documents without dry_run, or with false or null, still imports', async (t) => {
  const { tool, pid, file, docs } = await connect(t);
  for (const [i, extra] of [{}, { dry_run: false }, { dry_run: null }].entries()) {
    const r = await tool('kaiju_import_documents', { project_id: pid, files: [file(`doc-${i}.md`)], ...extra });
    assert.equal(r.created.length, 1, JSON.stringify(extra));
    assert.equal(docs().length, i + 1);
  }
});
