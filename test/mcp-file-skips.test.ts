import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function connect(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'full');
  const filesDir = mkdtempSync(join(tmpdir(), 'kaiju-skips-files-'));
  const server = serve({ fetch: createApp({ store, auth, filesDir }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call: rpc, kill } = mcpClient({ KAIJU_URL: url, KAIJU_TOKEN: token });
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-skips-'));
  t.after(() => { kill(); server.close(); rmSync(dir, { recursive: true, force: true }); rmSync(filesDir, { recursive: true, force: true }); });
  const tool = async (name: string, args: unknown) => {
    const r = await rpc('tools/call', { name, arguments: args });
    assert.ok(!r.result.isError, r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const count = (kind: string) => (db.prepare('SELECT COUNT(*) AS n FROM entities WHERE kind = ?').get(kind) as { n: number }).n;
  return { store, tool, pid, dir, count };
}
const RAW = /ENOENT|EISDIR|EACCES|stat /;

test('import documents: each skipped file gets a plain sentence, and a good file in the same call is still imported', async (t) => {
  const { tool, pid, dir, count } = await connect(t);
  const good = join(dir, 'good-notes.md'); writeFileSync(good, '# Notes\nHello');
  const folder = join(dir, 'folder.md'); mkdirSync(folder);
  const big = join(dir, 'big.txt'); writeFileSync(big, ''); truncateSync(big, 300_001);
  const missing = join(dir, 'missing.md');
  const odd = join(dir, 'x.exe'); writeFileSync(odd, 'x');
  const r = await tool('kaiju_import_documents', { project_id: pid, files: [{ path: missing }, { path: folder }, { path: big }, { path: odd }, { path: good }] });
  const why = (p: string) => r.skipped.find((s: any) => s.title === p);
  assert.equal(why(missing).reason, 'There is no file at this path. Check the path and try again.');
  assert.equal(why(folder).reason, 'This is a folder, not a file. Give the path of a file.');
  assert.equal(why(big).reason, 'The file is over 300 KB, so it was not imported. Split it into smaller files.');
  assert.match(why(odd).reason, /only \.md, \.txt and \.html/);
  assert.equal(r.skipped.length, 4);
  for (const s of r.skipped) { assert.equal(s.kind, 'file'); assert.doesNotMatch(s.reason, RAW); }
  assert.equal(r.created.length, 1);
  assert.equal(count('doc'), 1);
});

test('upload screenshots: each skipped file gets a plain sentence, and a good picture in the same call is still added', async (t) => {
  const { tool, pid, dir, count } = await connect(t);
  const good = join(dir, 'good.png'); writeFileSync(good, PNG);
  const folder = join(dir, 'folder.png'); mkdirSync(folder);
  const big = join(dir, 'big.png'); writeFileSync(big, ''); truncateSync(big, 10 * 1024 * 1024 + 1);
  const missing = join(dir, 'missing.png');
  const odd = join(dir, 'x.bmp'); writeFileSync(odd, 'x');
  const r = await tool('kaiju_upload_screenshots', { project_id: pid, items: [{ path: missing }, { path: folder }, { path: big }, { path: odd }, { path: good, part: 'Nowhere' }, { path: good }] });
  const why = (p: string) => r.skipped.find((s: any) => s.path === p)?.reason;
  assert.equal(why(missing), 'There is no file at this path. Check the path and try again.');
  assert.equal(why(folder), 'This is a folder, not a file. Give the path of a file.');
  assert.equal(why(big), 'The picture is over 10 MB, so it was not added. Make it smaller, for example save it as JPEG.');
  assert.match(why(odd), /only png, jpg, gif and webp/);
  const unknown = r.skipped.find((s: any) => s.path === good).reason;
  assert.equal(unknown, 'This project has no component named "Nowhere". Check the name with kaiju_get_project, or leave "part" out.');
  assert.equal(r.skipped.length, 5);
  for (const s of r.skipped) { assert.equal(typeof s.path, 'string'); assert.doesNotMatch(s.reason, RAW); }
  assert.equal(r.added.length, 1);
  assert.equal(count('shot'), 1);
});
