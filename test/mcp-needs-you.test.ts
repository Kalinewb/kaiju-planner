// What kaiju_needs_you tells Claude Code is waiting for the owner: which records, in which group, and how many.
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
import type { TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

/** A planner in this process, and a way to ask a connector with a token of the given power level what is waiting. */
async function planner(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-home-')); // so remembered power levels are never touched
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = (scope: TokenScope) => {
    const { token } = tokens.create(`${scope} agent`, scope);
    const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
    t.after(() => { kill(); });
    return async (project_id: string) => {
      const m = await call('tools/call', { name: 'kaiju_needs_you', arguments: { project_id } });
      assert.ok(!m.result.isError, `${scope}: ${m.result.content[0].text}`);
      return JSON.parse(m.result.content[0].text);
    };
  };
  return { store, connect };
}

/** The parts of each listed row that say which record it is and why it waits. */
const listed = (rows: any[]) => rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, why: r.why }));

test('MCP needs you: each waiting item is listed once in its group, and finished ones are not', async (t) => {
  const { store, connect } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'Garden planner' } }).id;
  store.approve(pid);
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data }).id;
  const draft = add('feature', { name: 'Plant list' });
  store.approve(add('feature', { name: 'Sign in' }));
  const decision = add('decision', { name: 'Which database?', question: 'Where is the data kept?', options: 'SQLite\nPostgres' });
  const fixed = add('issue', { name: 'Photos upside down' });
  store.setStatus(fixed, 'Fixed (needs retest)');
  store.setStatus(add('issue', { name: 'Login loops' }), 'Verified', true);
  add('issue', { name: 'Slow search' }); // still open: counted, but nothing for the owner to do yet

  for (const scope of ['drafts', 'admin'] as const) {
    const needs = await connect(scope)(pid);
    assert.deepEqual(listed(needs.decide), [{ id: decision, kind: 'decision', title: 'Which database?', why: 'A decision has not been made' }], scope);
    assert.deepEqual(listed(needs.drafts), [{ id: draft, kind: 'feature', title: 'Plant list', why: 'Not approved yet' }], scope);
    assert.deepEqual(listed(needs.retest), [{ id: fixed, kind: 'issue', title: 'Photos upside down', why: 'Marked as fixed, not checked yet' }], scope);
    assert.equal(needs.count, 3, scope);
    assert.equal(needs.issues_open, 1, scope);
  }
});

test('MCP needs you: a project with nothing waiting returns empty groups', async (t) => {
  const { store, connect } = await planner(t);
  const pid = store.create({ kind: 'project', data: { name: 'Finished idea' } }).id;
  store.approve(pid);

  for (const scope of ['drafts', 'admin'] as const) {
    assert.deepEqual(await connect(scope)(pid), { decide: [], drafts: [], retest: [], count: 0, issues_open: 0 }, scope);
  }
});
