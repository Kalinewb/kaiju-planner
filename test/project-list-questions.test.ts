// kaiju_list_projects gives the same question count as Needs you, and keeps the older open_questions as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { mcpClient } from './mcp-client.ts';

test('MCP list projects: needs_you_questions matches Needs you, with Chat off and on', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-home-'));
  const { token } = new ApiTokens(db).create('reader', 'drafts');
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(home, { recursive: true, force: true }); });
  const ok = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    assert.ok(!m.result.isError, `${name}: ${m.result.content[0].text}`);
    return JSON.parse(m.result.content[0].text);
  };

  // Two decisions with nothing flagged and one feature with a flagged field.
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const make = (kind: string, name: string, extra: Record<string, unknown> = {}) => store.create({ kind, project_id: pid, data: { name }, ...extra }).id;
  store.setStatus(make('decision', 'Which database?'), 'Not decided');
  store.setStatus(make('decision', 'Which host?'), 'Proposed');
  make('feature', 'Sign in', { flags: { name: 'clarify' } });

  const counts = async () => {
    const row = (await ok('kaiju_list_projects', {})).find((x: any) => x.id === pid);
    const needs = await ok('kaiju_needs_you', { project_id: pid });
    return { list: row.needs_you_questions, needsYou: needs.decide.length, older: row.open_questions };
  };
  assert.deepEqual(await counts(), { list: 3, needsYou: 3, older: 1 });
  saveExperimentalSettings(db, { chat: true });
  assert.deepEqual(await counts(), { list: 1, needsYou: 1, older: 1 });
});
