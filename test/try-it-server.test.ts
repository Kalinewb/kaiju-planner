// "Try it" (experimental) on a real planner: the cards use only the status, comment and create calls that already exist.
// What is sent back reaches Claude Code's issue brief, an issue made from a feature gets the feature's component, the
// version on screen is checked, the token levels are unchanged, and the connector asks Claude Code to say how to try it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { issueName } from '../shared/try-list.ts';
import { mcpClient } from './mcp-client.ts';

async function planner() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text();
    return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const token = async (scope: string) => {
    const t = (await owner('POST', '/api/tokens', { name: scope, scope })).json.token;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t}` });
  };
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } })).json.id as string;
  return { store, owner, token, pid };
}

test('try it server: a fix sent back is Open, and the words reach the issue brief a manager token reads', async () => {
  const { owner, token, pid } = await planner();
  const issue = (await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'Save does nothing', problem: 'Nothing happens' } })).json;
  const fixed = (await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Fixed (needs retest)' })).json;
  // What the card sends: Open with the version on screen, then the words as a comment.
  const opened = await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Open', confirmed: false, if_updated_at: fixed.updated_at });
  assert.equal(opened.status, 200);
  assert.equal(opened.json.status, 'Open');
  assert.equal((await owner('POST', `/api/entities/${issue.id}/comments`, { body: 'The name still goes back after a moment.' })).status, 201);
  const manager = await token('manager');
  const brief = await manager('GET', `/api/entities/${issue.id}/issue-brief`);
  assert.equal(brief.status, 200);
  assert.match(brief.json.markdown, /Discussion[\s\S]*The name still goes back after a moment\./);
  const list = await manager('GET', `/api/projects/${pid}/issues-brief`);
  assert.match(list.json.markdown, /The name still goes back after a moment\./);
});

test('try it server: a change made with an older version is refused with the newer record, and saves nothing', async () => {
  const { owner, pid } = await planner();
  const issue = (await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'Old' } })).json;
  const shown = (await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Fixed (needs retest)' })).json;
  await new Promise((r) => setTimeout(r, 5));
  const newer = (await owner('PATCH', `/api/entities/${issue.id}`, { data: { problem: 'Written somewhere else' } })).json;
  assert.notEqual(newer.updated_at, shown.updated_at);
  const r = await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Verified', confirmed: false, if_updated_at: shown.updated_at });
  assert.equal(r.status, 409);
  assert.equal(r.json.changed, true);
  assert.equal(r.json.entity.data.problem, 'Written somewhere else');
  assert.equal((await owner('GET', `/api/entities/${issue.id}`)).json.entity.status, 'Fixed (needs retest)');
});

test('try it server: the issue made from a feature is linked to it, gets its component, and leaves its status alone', async () => {
  const { owner, pid } = await planner();
  const part = (await owner('POST', '/api/entities', { kind: 'part', project_id: pid, data: { name: 'Settings' } })).json;
  const feature = (await owner('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'Rename a project', part_id: part.id } })).json;
  await owner('POST', `/api/entities/${feature.id}/approve`, {});
  await owner('POST', `/api/entities/${feature.id}/status`, { status: 'Testing' });
  const words = 'The new name is not shown in the menu until I reload the page, and then it shows twice';
  const made = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: issueName(words), problem: words, feature_id: feature.id, type: 'Bug' } });
  assert.equal(made.status, 201);
  assert.equal(made.json.data.feature_id, feature.id);
  assert.equal(made.json.data.part_id, part.id, 'the planner fills in the component from the feature');
  assert.equal(made.json.data.problem, words);
  assert.equal(made.json.status, 'Open');
  assert.ok(made.json.title.length <= 80);
  assert.equal((await owner('GET', `/api/entities/${feature.id}`)).json.entity.status, 'Testing');
});

test('try it server: a drafts and a manager token are still refused Verified; the owner may set it', async () => {
  const { owner, token, pid } = await planner();
  for (const scope of ['drafts', 'manager']) {
    const as = await token(scope);
    const issue = (await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: scope } })).json;
    await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Fixed (needs retest)' });
    assert.equal((await as('POST', `/api/entities/${issue.id}/status`, { status: 'Verified', note: 'it works' })).status, 403, scope);
    assert.equal((await owner('GET', `/api/entities/${issue.id}`)).json.entity.status, 'Fixed (needs retest)', scope);
  }
  const issue = (await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: 'owner' } })).json;
  const fixed = (await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Fixed (needs retest)' })).json;
  assert.equal((await owner('POST', `/api/entities/${issue.id}/status`, { status: 'Verified', confirmed: false, if_updated_at: fixed.updated_at })).json.status, 'Verified');
});

test('try it server: the switch is off by default, and an old client that never sends it changes nothing about it', async () => {
  const { owner } = await planner();
  assert.equal((await owner('GET', '/api/experimental')).json.try_it, false);
  assert.equal((await owner('POST', '/api/experimental', { idea_box: true })).json.try_it, false);
  assert.equal((await owner('POST', '/api/experimental', { try_it: true })).json.try_it, true);
  assert.equal((await owner('POST', '/api/experimental', { try_it: 'yes' })).status, 400);
  assert.equal((await owner('GET', '/api/experimental')).json.try_it, true);
});

test('try it server: kaiju_set_status and kaiju_record_progress ask for one plain sentence on how to try it, and keep every sentence they had', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: new ApiTokens(db).create('d', 'drafts').token });
  t.after(() => { kill(); });
  const tools = (await call('tools/list')).result.tools as { name: string; description: string; inputSchema: { required?: string[]; properties: Record<string, unknown> } }[];
  const get = (n: string) => tools.find((x) => x.name === n)!;
  const sentence = 'For Fixed (needs retest) or Testing, also say in the note, in one plain sentence, what the owner should do to try it.';
  for (const name of ['kaiju_set_status', 'kaiju_record_progress']) assert.ok(get(name).description.includes(sentence), name);
  assert.match(get('kaiju_set_status').description, /A short evidence-based "note" is required and is kept as a comment\./);
  assert.match(get('kaiju_set_status').description, /Verified and Won't fix need an admin or full token/);
  assert.match(get('kaiju_record_progress').description, /A part counts as done only when the planner accepted it\./);
  assert.deepEqual(get('kaiju_set_status').inputSchema.required, ['id', 'status', 'note']);
  assert.deepEqual(Object.keys(get('kaiju_set_status').inputSchema.properties), ['id', 'status', 'note']);
  assert.deepEqual(get('kaiju_record_progress').inputSchema.required, ['entries']);
});
