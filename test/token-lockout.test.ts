// The access-token lockout: unknown or revoked tokens are slowed on their own count, so they never lock the login or
// the tokens that work, and wrong passwords never lock tokens. A locked unknown token is told how long to wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const MIN = 60_000;
const UNKNOWN = `kpt_${'x'.repeat(40)}`;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(() => clock.t) });
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const login = (password = PW) => call('POST', '/api/auth/login', { password });
  const session = (await login()).cookie;
  const mkToken = async (scope = 'drafts') => {
    const r = await call('POST', '/api/tokens', { name: `t-${scope}`, scope }, { cookie: session });
    assert.equal(r.status, 201);
    return r.json as { id: string; token: string };
  };
  const whoami = (token: string, ip = '192.168.1.5') => call('GET', '/api/whoami', undefined, { authorization: `Bearer ${token}`, 'x-forwarded-for': ip });
  return { clock, call, login, session, mkToken, whoami };
}

test('five wrong login passwords lock the login, but not a valid token from the same address', async () => {
  const { login, mkToken, whoami } = await setup();
  const drafts = await mkToken('drafts');
  for (let i = 0; i < 5; i++) assert.equal((await login('bad guess')).status, 401);
  assert.equal((await login()).status, 429); // the login stays locked
  const r = await whoami(drafts.token);
  assert.equal(r.status, 200);
  assert.equal(r.json.scope, 'drafts');
  assert.equal((await login()).status, 429); // and using the token did not unlock it
});

test('five calls with a revoked token lock neither the login nor another valid token', async () => {
  const { call, login, session, mkToken, whoami } = await setup();
  const old = await mkToken('drafts');
  const other = await mkToken('manager');
  assert.equal((await call('DELETE', `/api/tokens/${old.id}`, {}, { cookie: session })).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await whoami(old.token);
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.');
  }
  assert.equal((await login()).status, 200);
  assert.equal((await whoami(other.token)).status, 200);
  assert.equal((await call('GET', '/api/entities', undefined, { authorization: `Bearer ${other.token}` })).status, 200);
});

test('after five unknown tokens the next one is told to wait 1 minute and where to fix it, and works again after the wait', async () => {
  const { clock, mkToken, whoami } = await setup();
  const valid = await mkToken('drafts');
  for (let i = 0; i < 5; i++) assert.equal((await whoami(UNKNOWN)).status, 401);
  const r = await whoami(UNKNOWN);
  assert.equal(r.status, 429);
  assert.match(r.json.error, /1 minute/);
  assert.match(r.json.error, /Settings/);
  assert.match(r.json.error, /Claude Code access/);
  assert.equal((await whoami(valid.token)).status, 200); // a valid token is never refused by the lockout
  clock.t += MIN - 1000;
  assert.equal((await whoami(UNKNOWN)).status, 429); // one second left still says a whole minute
  clock.t += 1000;
  const after = await whoami(UNKNOWN);
  assert.equal(after.status, 401); // the wait has passed: back to the plain answer, not a lockout
  assert.equal(after.json.error, 'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.');
  // That try counted again, so the next wait is longer, said in minutes.
  const longer = await whoami(UNKNOWN);
  assert.equal(longer.status, 429);
  assert.match(longer.json.error, /2 minutes/);
});

test('unknown tokens from one address do not lock out unknown-token calls from another address', async () => {
  const { whoami } = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await whoami(UNKNOWN)).status, 401);
  assert.equal((await whoami(UNKNOWN)).status, 429);
  const elsewhere = await whoami(UNKNOWN, '192.168.1.6');
  assert.equal(elsewhere.status, 401);
  assert.equal(elsewhere.json.error, 'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.');
});

test('wrong passwords and unknown tokens from one address each keep their own count', async () => {
  const { login, whoami } = await setup();
  // Four of each from the same address: neither reaches five, so neither is locked.
  for (let i = 0; i < 4; i++) assert.equal((await login('bad guess')).status, 401);
  for (let i = 0; i < 4; i++) assert.equal((await whoami(UNKNOWN)).status, 401);
  assert.equal((await whoami(UNKNOWN)).status, 401); // the fifth unknown token: still the plain answer
  assert.equal((await login()).status, 200);
});
