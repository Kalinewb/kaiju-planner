import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('MCP screenshots: files whose names a header cannot carry are added, and keep their names', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-names-'));
  const filesDir = join(dir, 'files');
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'drafts');
  const server = serve({ fetch: createApp({ store, auth, filesDir }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const { call, kill } = mcpClient({ KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const project_id = store.create({ kind: 'project', data: { name: 'P' } }).id;

  // [file name, the screenshot's name in the planner]. Each picture gets its own last byte, so a mix-up shows.
  const cases = [
    ['Screenshot 2026-01-31 at 3.04.05 PM.png', 'Screenshot 2026 01 31 at 3.04.05 PM'],
    ['Launch 🚀.png', 'Launch 🚀'],
    ['Снимок экрана 画面.png', 'Снимок экрана 画面'],
    ['plain-name.png', 'plain name'],
  ];
  const pictures = cases.map((_, i) => Buffer.concat([PNG, Buffer.from([i])]));
  const items = cases.map(([file], i) => { const path = join(dir, file); writeFileSync(path, pictures[i]); return { path }; });
  const r = await call('tools/call', { name: 'kaiju_upload_screenshots', arguments: { project_id, items } });
  assert.ok(!r.result.isError, r.result.content[0].text);
  assert.deepEqual(JSON.parse(r.result.content[0].text), { added: cases.map(([, name]) => name), skipped: [] });

  const shots = store.list({ kind: 'shot', project_id });
  assert.equal(shots.length, cases.length);
  cases.forEach(([file, name], i) => {
    const shot = shots.find((s) => s.data.name === name);
    assert.ok(shot, name);
    assert.deepEqual(readFileSync(join(filesDir, shot.data.file)), pictures[i], file);
  });
  const stored = (db.prepare('SELECT name FROM files').all() as { name: string }[]).map((f) => f.name);
  assert.ok(stored.includes('plain-name.png')); // an ordinary name is sent unchanged
});
