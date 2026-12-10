// A comment, token name or token power level that is not text gets a plain 400 and saves nothing, instead of being
// turned into text such as "[object Object]" and stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const COMMENT_AS_TEXT = 'Write your comment as text, then send it again.';
const TOKEN_AS_TEXT = 'Write the token name and power level as text, then send them again.';
const NOT_TEXT: unknown[] = [{ text: 'hi' }, ['hi'], 7, 0, true, false];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const tokens = new ApiTokens(db);
  const bearer = (scope: string) => ({ authorization: `Bearer ${tokens.create(`${scope} bot`, scope).token}` });
  const post = (p: string, body: unknown, h: Record<string, string>) =>
    app.request(p, { method: 'POST', headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  const login = await post('/api/auth/login', { password: PW }, {});
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { store, post, cookie, bearer, pid, count };
}

async function assertRefused(r: Response, status: number, error: string, what: string) {
  assert.equal(r.status, status, what);
  assert.equal((await r.json() as { error: string }).error, error, what);
}

test('a comment that is not text is refused and not saved; text comments still work', async () => {
  const s = await setup();
  const path = `/api/entities/${s.pid}/comments`;
  const drafts = s.bearer('drafts'); const manager = s.bearer('manager');
  const before = { comments: s.count('comments'), history: s.count('history') };
  for (const [who, h] of [['the owner', { cookie: s.cookie }], ['a manager token', manager]] as const)
    for (const body of NOT_TEXT)
      await assertRefused(await s.post(path, { body }, h), 400, COMMENT_AS_TEXT, `${who}: ${JSON.stringify(body)}`);
  // The token's power is checked before what it sent.
  const refused = await s.post(path, { body: { text: 'hi' } }, drafts);
  assert.equal(refused.status, 403);
  assert.notEqual((await refused.json() as { error: string }).error, COMMENT_AS_TEXT);
  for (const sent of [{}, { body: null }, { body: '' }, { body: '  ' }])
    await assertRefused(await s.post(path, sent, manager), 400, 'Write something first.', JSON.stringify(sent));
  assert.deepEqual({ comments: s.count('comments'), history: s.count('history') }, before);

  assert.equal((await s.post(path, { body: 'Looks good' }, manager)).status, 201);
  assert.deepEqual(s.store.comments(s.pid).map((c) => c.body), ['Looks good']);
});

test('a token name or power level that is not text creates no token; normal tokens still work', async () => {
  const s = await setup();
  const full = s.bearer('full');
  const before = s.count('api_tokens');
  for (const [who, h] of [['the owner', { cookie: s.cookie }], ['a full token', full]] as const)
    for (const v of NOT_TEXT) {
      await assertRefused(await s.post('/api/tokens', { name: v }, h), 400, TOKEN_AS_TEXT, `${who}: name ${JSON.stringify(v)}`);
      await assertRefused(await s.post('/api/tokens', { name: 'Laptop', scope: v }, h), 400, TOKEN_AS_TEXT, `${who}: scope ${JSON.stringify(v)}`);
    }
  assert.equal(s.count('api_tokens'), before);

  const made = await s.post('/api/tokens', { name: 'Laptop', scope: 'manager' }, { cookie: s.cookie });
  assert.equal(made.status, 201);
  assert.equal((await made.json() as { scope: string }).scope, 'manager');
  const plain = await s.post('/api/tokens', { name: 'Phone' }, { cookie: s.cookie });
  assert.equal(plain.status, 201);
  assert.equal((await plain.json() as { scope: string }).scope, 'drafts');
  assert.equal(s.count('api_tokens'), before + 2);
});
