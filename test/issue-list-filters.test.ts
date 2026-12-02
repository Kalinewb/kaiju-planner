// A mistyped status or severity in the issue list is answered with the valid values, never with everything or nothing.
// Capital letters, spaces, dashes and underscores are forgiven; valid calls keep returning what they always did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function setup(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('drafts agent', 'drafts');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const home = mkdtempSync(join(tmpdir(), 'kaiju-mcp-home-'));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token } });
  t.after(() => { child.kill(); server.close(); rmSync(home, { recursive: true, force: true }); });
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
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const issue = (name: string, status: string, severity?: string) => {
    const id = store.create({ kind: 'issue', project_id: pid, data: { name, ...(severity ? { severity } : {}) } }).id;
    if (status !== 'Open') store.setStatus(id, status);
  };
  issue('Open high', 'Open', 'High'); issue('Open unset', 'Open');
  issue('Retest low', 'Fixed (needs retest)', 'Low'); issue('Closed blocker', 'Verified', 'Blocker');
  const titles = async (name: string, filter: Record<string, unknown>) => {
    const r = await tool(name, { project_id: pid, ...filter });
    assert.ok(!r.err, r.text);
    const j = JSON.parse(r.text);
    return name === 'kaiju_list_issues' ? j.map((x: any) => x.title).sort() : [...j.markdown.matchAll(/^## (.+)$/gm)].map((m: any) => m[1]).sort();
  };
  return { pid, tool, titles, url, token };
}

const STATUS_HELP = 'open, retest, closed, all';
const SEVERITY_HELP = 'Not set, Low, Medium, High, Blocker';

test('issue list: capital and spaced variants of a status or severity work like the plain value', async (t) => {
  const { titles } = await setup(t);
  for (const name of ['kaiju_list_issues', 'kaiju_issues_brief']) {
    const open = await titles(name, { status: 'open' });
    assert.deepEqual(open, ['Open high', 'Open unset']);
    for (const v of ['Open', 'OPEN', ' open ']) assert.deepEqual(await titles(name, { status: v }), open, `${name} ${v}`);
    const retest = await titles(name, { status: 'retest' });
    assert.deepEqual(retest, ['Retest low']);
    for (const v of ['Retest', 'needs retest', 'Needs Retest', 'needs-retest', 'needs_retest']) assert.deepEqual(await titles(name, { status: v }), retest, `${name} ${v}`);
    assert.deepEqual(await titles(name, { status: 'Closed' }), ['Closed blocker']);
    assert.deepEqual(await titles(name, { status: 'ALL' }), ['Closed blocker', 'Open high', 'Open unset', 'Retest low']);
  }
  assert.deepEqual(await titles('kaiju_list_issues', { severity: 'high' }), ['Open high']);
  assert.deepEqual(await titles('kaiju_list_issues', { severity: 'BLOCKER' }), ['Closed blocker']);
  for (const v of ['Not set', 'not set', 'not-set', 'NOTSET', 'not_set']) assert.deepEqual(await titles('kaiju_list_issues', { severity: v }), ['Open unset'], v);
});

test('issue list: valid calls and no filter return what they always did', async (t) => {
  const { titles } = await setup(t);
  const all = ['Closed blocker', 'Open high', 'Open unset', 'Retest low'];
  assert.deepEqual(await titles('kaiju_list_issues', {}), all);
  assert.deepEqual(await titles('kaiju_list_issues', { status: '', severity: '' }), all);
  assert.deepEqual(await titles('kaiju_list_issues', { status: 'all', severity: 'Low' }), ['Retest low']);
  assert.deepEqual(await titles('kaiju_issues_brief', {}), ['Open high', 'Open unset']);
});

test('issue list: a mistyped status is answered with the valid values, not with every issue', async (t) => {
  const { pid, tool } = await setup(t);
  for (const name of ['kaiju_list_issues', 'kaiju_issues_brief']) for (const bad of ['opne', 'In progress', 'Fixed (needs retest)', 'done']) {
    const r = await tool(name, { project_id: pid, status: bad });
    assert.ok(r.err, `${name} ${bad} should be refused`);
    assert.ok(r.text.includes(`"${bad}"`), r.text);
    assert.ok(r.text.includes(STATUS_HELP), r.text);
    assert.doesNotMatch(r.text, /Error:|at .*\.ts|undefined|\[object/);
  }
});

test('issue list: a mistyped severity is answered with the valid values, not with an empty list', async (t) => {
  const { pid, tool } = await setup(t);
  for (const bad of ['hgih', 'Critical', 'urgent']) {
    const r = await tool('kaiju_list_issues', { project_id: pid, severity: bad });
    assert.ok(r.err, `${bad} should be refused`);
    assert.ok(r.text.includes(`"${bad}"`), r.text);
    assert.ok(r.text.includes(SEVERITY_HELP), r.text);
  }
});

test('issue list: the HTTP list and brief refuse the same way, with a 400 and plain words', async (t) => {
  const { pid, url, token } = await setup(t);
  const get = async (path: string) => { const r = await fetch(url + path, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, body: await r.json() as any }; };
  for (const path of ['issues', 'issues-brief']) {
    const s = await get(`/api/projects/${pid}/${path}?status=opne`);
    assert.equal(s.status, 400); assert.ok(s.body.error.includes(STATUS_HELP), s.body.error);
    const v = await get(`/api/projects/${pid}/${path}?severity=hgih`);
    assert.equal(v.status, 400); assert.ok(v.body.error.includes(SEVERITY_HELP), v.body.error);
  }
  assert.equal((await get(`/api/projects/${pid}/issues?status=Needs%20retest&severity=low`)).body.length, 1);
});
