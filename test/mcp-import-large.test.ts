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

// Runs the real connector against an in-process planner on an in-memory database. `failBulkCall` makes that
// numbered POST /api/bulk answer 503, to test a failure part-way through.
async function connect(t: test.TestContext, failBulkCall = 0) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'full');
  const filesDir = mkdtempSync(join(tmpdir(), 'kaiju-large-files-'));
  const app = createApp({ store, auth, filesDir });
  let bulkCalls = 0;
  const server = serve({
    fetch: (req: Request, ...env: any[]) => {
      if (req.method === 'POST' && new URL(req.url).pathname === '/api/bulk' && ++bulkCalls === failBulkCall) return new Response(JSON.stringify({ error: 'The planner is busy. Try again in a moment.' }), { status: 503, headers: { 'content-type': 'application/json' } });
      return (app.fetch as any)(req, ...env);
    }, port: 0, hostname: '127.0.0.1',
  });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn('node', ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, KAIJU_URL: url, KAIJU_TOKEN: token } });
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-large-'));
  t.after(() => { child.kill(); server.close(); rmSync(dir, { recursive: true, force: true }); rmSync(filesDir, { recursive: true, force: true }); });
  const lines: any[] = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let n = 0;
  const call = async (name: string, args: unknown) => {
    const id = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    for (let k = 0; k < 2400; k++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('no reply to ' + name);
  };
  const tool = async (name: string, args: unknown) => {
    const r = await call(name, args);
    assert.ok(!r.result.isError, r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const count = () => (db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'doc'").get() as { n: number }).n;
  const make = (n: number, size: number, extra: (i: number) => object = () => ({})) => {
    const files = [];
    for (let i = 0; i < n; i++) {
      const path = join(dir, `file-${String(i).padStart(3, '0')}.md`);
      writeFileSync(path, `# File ${i}\n` + 'x'.repeat(size));
      files.push({ path, ...extra(i) });
    }
    return files;
  };
  return { tool, pid, count, make };
}

test('20 files of about 290 KB are all imported, in several requests', async (t) => {
  const { tool, pid, count, make } = await connect(t);
  const files = make(20, 290_000);
  const r = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.equal(r.created.length, 20);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.not_imported, undefined);
  assert.equal(count(), 20);
});

test('501 small files are all imported, and a repeat run creates no duplicates', async (t) => {
  const { tool, pid, count, make } = await connect(t);
  const files = make(501, 20);
  const r = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.equal(r.created.length, 501);
  assert.equal(count(), 501);
  const again = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.equal(again.created.length, 0);
  assert.equal(again.skipped.length, 501);
  assert.equal(count(), 501);
});

test('a warning from a later batch names its file, not a position in the batch', async (t) => {
  const { tool, pid, make } = await connect(t);
  const files = make(20, 290_000, (i) => (i === 19 ? { section: 'Not a real section' } : {}));
  const r = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.equal(r.created.length, 20);
  const w = r.warnings.find((x: string) => x.includes('Not a real section'));
  assert.ok(w, JSON.stringify(r.warnings));
  assert.ok(w.startsWith('docs[19] ('), w);
  assert.ok(w.includes('file-019.md'), w);
});

test('when the second request fails, the report lists what was imported and what was not, and a repeat finishes the job', async (t) => {
  const { tool, pid, count, make } = await connect(t, 2);
  const files = make(20, 290_000);
  const r = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.ok(r.created.length > 0 && r.created.length < 20);
  assert.equal(r.created.length + r.not_imported.length, 20);
  assert.equal(count(), r.created.length);
  const names = new Set(r.not_imported.map((x: any) => x.path));
  assert.ok(files.slice(r.created.length).every((f) => names.has(f.path)));
  for (const x of r.not_imported) assert.match(x.reason, /busy/);
  assert.match(r.message, /Run the same call again/);
  const again = await tool('kaiju_import_documents', { project_id: pid, files });
  assert.equal(again.created.length, 20 - r.created.length);
  assert.equal(again.not_imported, undefined);
  assert.equal(count(), 20);
});

test('when the first request fails, the call still answers with an error', async (t) => {
  const { tool, pid, make, count } = await connect(t, 1);
  const files = make(3, 100);
  const r = await (async () => { try { return await tool('kaiju_import_documents', { project_id: pid, files }); } catch (e) { return e as Error; } })();
  assert.ok(r instanceof Error);
  assert.match(r.message, /busy/);
  assert.equal(count(), 0);
});
