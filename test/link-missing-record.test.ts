// POST /api/links: a missing, empty or non-text from_id/to_id is a plain 400 that says what to send, checked before anything
// is saved, for the owner and every token level. An id that is text but names no record is still the 404 "not_found".
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store, HttpError, LINK_ENDS_NEEDED, RECORD_NOT_FOUND } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const WORDS = 'Say which two records to connect: "from_id" and "to_id" must each be a record\'s id, written as text. Nothing was saved.';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const tokens = new ApiTokens(db);
  const call = async (body: unknown, h: Record<string, string>) => {
    const r = await app.request('/api/links', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() as { error?: string; code?: string } };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: PW }) });
  const callers: [string, Record<string, string>][] = [['the owner', { cookie: login.headers.get('set-cookie')!.split(';')[0] }]];
  for (const scope of TOKEN_SCOPES) callers.push([`a ${scope} token`, { authorization: `Bearer ${tokens.create(`${scope} bot`, scope).token}` }]);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const [a, b] = ['One', 'Two'].map((name) => store.create({ kind: 'feature', project_id: pid, data: { name } }).id);
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM links').get() as { n: number }).n;
  const history = () => (db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number }).n;
  return { store, call, callers, pid, a, b, count, history };
}

test('a missing, empty or non-text record id gets a plain 400 at every token level, and nothing is saved', async () => {
  const s = await setup();
  const ok = { project_id: s.pid, from_id: s.a, to_id: s.b, type: 'related' };
  const wrong: [string, unknown][] = [
    ['no from_id', { ...ok, from_id: undefined }], ['no to_id', { ...ok, to_id: undefined }],
    ['empty from_id', { ...ok, from_id: '' }], ['empty to_id', { ...ok, to_id: '' }],
    ['blank from_id', { ...ok, from_id: '   ' }], ['blank to_id', { ...ok, to_id: '\n\t' }],
    ['from_id is a number', { ...ok, from_id: 7 }], ['to_id is a list', { ...ok, to_id: [s.b] }],
    ['from_id is an object', { ...ok, from_id: {} }], ['to_id is null', { ...ok, to_id: null }],
  ];
  const history = s.history();
  for (const [who, h] of s.callers)
    for (const [name, body] of wrong) {
      const r = await s.call(body, h);
      assert.equal(r.status, 400, `${who}, ${name}`);
      assert.equal(r.json.error, WORDS, `${who}, ${name}`);
    }
  assert.equal(s.count(), 0);
  assert.equal(s.history(), history);
  // A good relationship is still saved.
  assert.equal((await s.call(ok, s.callers[0][1])).status, 201);
});

test('an id that is text but names no record is still a 404 with code not_found, at every token level', async () => {
  const s = await setup();
  for (const [who, h] of s.callers) {
    for (const body of [
      { project_id: s.pid, from_id: 'no-such-record', to_id: s.b, type: 'related' },
      { project_id: s.pid, from_id: s.a, to_id: 'no-such-record', type: 'related' },
    ]) {
      const r = await s.call(body, h);
      assert.equal(r.status, 404, who);
      assert.equal(r.json.code, 'not_found', who);
      assert.equal(r.json.error, RECORD_NOT_FOUND, who);
    }
  }
  assert.equal(s.count(), 0);
});

test('Store.addLink itself refuses a missing, empty or non-text id with the same 400, before anything is saved', () => {
  return setup().then((s) => {
    const base = { project_id: s.pid, from_id: s.a, to_id: s.b, type: 'related' };
    assert.equal(LINK_ENDS_NEEDED, WORDS);
    for (const bad of [undefined, null, '', '  ', 5, {}, []])
      for (const end of ['from_id', 'to_id'] as const)
        assert.throws(() => s.store.addLink({ ...base, [end]: bad } as never), (e: unknown) => e instanceof HttpError && e.status === 400 && e.message === WORDS, `${end} = ${JSON.stringify(bad)}`);
    assert.throws(() => s.store.addLink({ ...base, to_id: 'no-such-record' }), (e: unknown) => e instanceof HttpError && e.status === 404);
    assert.equal(s.count(), 0);
  });
});
