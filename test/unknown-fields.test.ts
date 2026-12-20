// A field name the planner does not know is not saved. Adding and updating a record say which names were left out,
// with the closest real one, so the text can be sent again instead of vanishing without a word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, TOKEN_SCOPES, type TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { ignoredFields } from '../shared/fieldNames.ts';
import { KINDS } from '../shared/schema.ts';
import { mcpClient } from './mcp-client.ts';

// The keys an add or update answered with before this, and still answers with when every name is known.
const USUAL_ANSWER = ['id', 'title', 'status', 'approved', 'has_unapproved_edits', 'data', 'needs_clarification'];

/** An in-process planner with one empty project, and a connector for it that has its own empty home folder. */
async function planner(t: test.TestContext, scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const app = createApp({ store, auth });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = mkdtempSync(join(tmpdir(), 'kaiju-unknown-fields-'));
  const { call: rpc, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); rmSync(home, { recursive: true, force: true }); });
  /** Calls a tool, fails the test if it is refused, and returns its reply. */
  const tool = async (name: string, args: unknown) => {
    const m = await rpc('tools/call', { name, arguments: args });
    assert.ok(!m.result.isError, m.result.content[0].text);
    return JSON.parse(m.result.content[0].text);
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { app, store, token, pid, rpc, tool };
}

for (const scope of TOKEN_SCOPES) {
  test(`adding with a ${scope} token: known fields are saved and the unknown ones are named`, async (t) => {
    const { store, pid, tool } = await planner(t, scope);
    const added = await tool('kaiju_add_item', { project_id: pid, kind: 'feature', data: { name: 'Export', description: 'Save a copy.', expected: 'A file appears.', zzz: 'x' } });
    assert.deepEqual(added.ignored_fields, [{ field: 'expected', did_you_mean: 'expected_result' }, { field: 'zzz' }]);
    const saved = store.get(added.id);
    assert.equal(saved.data.name, 'Export');
    assert.equal(saved.data.description, 'Save a copy.');
    assert.equal(saved.data.expected_result, undefined, 'nothing is guessed into a real field');
    assert.equal(saved.data.expected, undefined);
  });

  test(`updating with a ${scope} token: known fields are saved and the unknown ones are named`, async (t) => {
    const { store, pid, tool } = await planner(t, scope);
    const { id } = await tool('kaiju_add_item', { project_id: pid, kind: 'feature', data: { name: 'Export' } });
    const updated = await tool('kaiju_update_item', { id, data: { problem: 'No way to save.', expected: 'A file appears.' } });
    assert.deepEqual(updated.ignored_fields, [{ field: 'expected', did_you_mean: 'expected_result' }]);
    assert.equal(updated.data.problem, 'No way to save.');
    assert.equal(store.get(id).data.problem, 'No way to save.');
    assert.equal(store.get(id).data.expected_result, undefined);
  });
}

test('a close misspelling is answered with the real name, and sending it again saves the text', async (t) => {
  const { store, pid, tool } = await planner(t, 'drafts');
  const { id } = await tool('kaiju_add_item', { project_id: pid, kind: 'feature', data: { name: 'Export' } });
  const wrong = await tool('kaiju_update_item', { id, data: { expected_resutl: 'A file appears.' } });
  assert.deepEqual(wrong.ignored_fields, [{ field: 'expected_resutl', did_you_mean: 'expected_result' }]);
  const right = await tool('kaiju_update_item', { id, data: { expected_result: 'A file appears.' } });
  assert.ok(!('ignored_fields' in right));
  assert.equal(store.get(id).data.expected_result, 'A file appears.');
});

test('with only known fields, add and update answer exactly as before', async (t) => {
  const { pid, tool } = await planner(t, 'drafts');
  const added = await tool('kaiju_add_item', { project_id: pid, kind: 'issue', data: { name: 'Crash', expected: 'It saves.' } });
  assert.deepEqual(Object.keys(added), USUAL_ANSWER);
  const updated = await tool('kaiju_update_item', { id: added.id, data: { fix: 'Check the name.' } });
  assert.deepEqual(Object.keys(updated), USUAL_ANSWER);
});

test('the HTTP API names unknown fields only when there are some, for a token and for a login', async (t) => {
  const { app, token, pid } = await planner(t, 'drafts');
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, body: JSON.stringify({ password: 'correct horse battery' }) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  for (const who of [{ authorization: `Bearer ${token}` }, { cookie }] as Record<string, string>[]) {
    const send = async (method: string, path: string, data: unknown) => {
      const r = await app.request(path, { method, headers: { 'content-type': 'application/json', ...who }, body: JSON.stringify({ kind: 'task', project_id: pid, data }) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
      assert.ok(r.ok, `${method} ${path}: ${r.status}`);
      return r.json() as Promise<any>;
    };
    const known = await send('POST', '/api/entities', { name: 'Index' });
    assert.ok(!('ignored_fields' in known));
    assert.ok(!('ignored_fields' in await send('PATCH', `/api/entities/${known.id}`, { description: 'Names first.' })));
    const added = await send('POST', '/api/entities', { name: 'Tidy', feature: 'x' });
    assert.deepEqual(added.ignored_fields, [{ field: 'feature', did_you_mean: 'feature_id' }]);
    const updated = await send('PATCH', `/api/entities/${known.id}`, { prority: 'High' });
    assert.deepEqual(updated.ignored_fields, [{ field: 'prority', did_you_mean: 'priority' }]);
  }
});

test('the add and update tools say that unknown field names are reported', async (t) => {
  const { rpc } = await planner(t, 'drafts');
  const { result } = await rpc('tools/list');
  for (const name of ['kaiju_add_item', 'kaiju_update_item'])
    assert.match(result.tools.find((x: any) => x.name === name).description, /ignored_fields/, name);
});

test('closest field: other spellings, labels, "title", slips and shortened names', () => {
  const cases: [string, string, string][] = [
    ['feature', 'expected', 'expected_result'],
    ['feature', 'expected_results', 'expected_result'],
    ['feature', 'expectedResult', 'expected_result'],
    ['feature', 'Acceptance criteria', 'acceptance'],
    ['feature', 'acceptance_criteria', 'acceptance'],
    ['feature', 'title', 'name'],
    ['feature', 'naem', 'name'],
    ['feature', 'desc', 'description'],
    ['task', 'phase', 'phase_id'],
    ['issue', 'step', 'steps'],
    ['issue', 'expected_result', 'expected'],
  ];
  for (const [kind, sent, meant] of cases) assert.deepEqual(ignoredFields(kind, { [sent]: 'x' }), [{ field: sent, did_you_mean: meant }], `${kind}: ${sent}`);
});

test('closest field: no hint for a name that is not close, or for a field tokens cannot write', () => {
  for (const sent of ['zzz', 'id', 'date', 'status', '', '___', 'x'.repeat(5000), 'origin_', 'original', 'constructor', '__proto__'])
    assert.deepEqual(ignoredFields('feature', JSON.parse(`{${JSON.stringify(sent)}:"x"}`)), [{ field: sent }], sent.slice(0, 20));
});

test('every real field name of every kind counts as known, and data that is not an object names nothing', () => {
  for (const def of Object.values(KINDS)) assert.deepEqual(ignoredFields(def.kind, Object.fromEntries(def.fields.map((f) => [f.key, 'x']))), [], def.kind);
  for (const data of [undefined, null, 'name', ['name'], 7]) assert.deepEqual(ignoredFields('feature', data), []);
});

test('the last word of a field: result means expected_result on a feature, and nothing is guessed when two fields end the same way', () => {
  assert.deepEqual(ignoredFields('feature', { result: 'x' }), [{ field: 'result', did_you_mean: 'expected_result' }]);
  assert.deepEqual(ignoredFields('feature', { Result: 'x' }), [{ field: 'Result', did_you_mean: 'expected_result' }]);
  // "notes" ends both docs_notes and technical_notes; "change" ends must_not_change and may_change.
  for (const sent of ['notes', 'change']) assert.deepEqual(ignoredFields('feature', { [sent]: 'x' }), [{ field: sent }], sent);
  // Below 4 letters nothing new is guessed ("id" ends several fields), and a closer match still wins.
  assert.deepEqual(ignoredFields('feature', { id: 'x' }), [{ field: 'id' }]);
  assert.deepEqual(ignoredFields('feature', { expected: 'x' }), [{ field: 'expected', did_you_mean: 'expected_result' }]);
  assert.deepEqual(ignoredFields('task', { phase: 'x' }), [{ field: 'phase', did_you_mean: 'phase_id' }]);
});
