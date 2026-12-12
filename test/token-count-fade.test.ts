// The unknown-token count fades: when no unknown or revoked token has come from an address for 24 hours, its count is
// forgotten, so one old, stopped mistake does not make the next lockout longer. Any unknown token, refused or not,
// starts the 24 hours again, so the limit holds while tries continue. The login count does not fade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const UNKNOWN = `kpt_${'x'.repeat(40)}`;
const HOME = '192.168.1.5';

/** A limiter that also notes which keys were cleared, so a test can see a forgotten count without reading its insides. */
class WatchedLimiter extends LoginLimiter {
  cleared: string[] = [];
  ok(key: string) { this.cleared.push(key); super.ok(key); }
}

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const limiter = new WatchedLimiter(() => clock.t);
  const app = createApp({ store, auth, trustProxy: true, limiter });
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': HOME, 'x-forwarded-proto': 'http', ...headers },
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
  const whoami = (token: string, ip = HOME) => call('GET', '/api/whoami', undefined, { authorization: `Bearer ${token}`, 'x-forwarded-for': ip });
  /** An unknown token that is counted: the plain answer. */
  const counted = async (ip = HOME) => {
    const r = await whoami(UNKNOWN, ip);
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.');
  };
  /** An unknown token refused by the lockout, told to wait this long. */
  const refused = async (wait: string, ip = HOME) => {
    const r = await whoami(UNKNOWN, ip);
    assert.equal(r.status, 429);
    assert.match(r.json.error, new RegExp(`Try again in ${wait}\\.`));
  };
  /** Runs the count up past the first lockout: 6 counted tries, ending in a 2-minute lock. */
  const growPastFirstLock = async (ip = HOME) => {
    for (let i = 0; i < 5; i++) await counted(ip);
    await refused('1 minute', ip);
    clock.t += MIN;
    await counted(ip);
    await refused('2 minutes', ip);
  };
  return { clock, limiter, login, mkToken, whoami, counted, refused, growPastFirstLock };
}

test('after a quiet day the unknown-token count is forgotten: 5 tries get the plain answer, the 6th waits 1 minute', async () => {
  const { clock, counted, refused, growPastFirstLock } = await setup();
  await growPastFirstLock();
  clock.t += DAY; // a whole day since the last unknown token (the refused one)
  for (let i = 0; i < 5; i++) await counted();
  await refused('1 minute');
});

test('one minute short of a quiet day the old count still applies, so the next wait is longer', async () => {
  const { clock, counted, refused, growPastFirstLock } = await setup();
  await growPastFirstLock();
  clock.t += DAY - MIN;
  await counted(); // the 2-minute lock has long ended, so this one is counted: the 7th
  await refused('4 minutes');
});

test('tries 12 hours apart, and a refused try during a lock, keep the count', async () => {
  const { clock, counted, refused } = await setup();
  for (let i = 0; i < 5; i++) await counted(); // the 5th starts a 1-minute lock
  for (let i = 0; i < 3; i++) { clock.t += 12 * HOUR; await counted(); } // 36 hours in all, never 24 quiet: 6th, 7th, 8th
  await refused('8 minutes');

  // A refused try restarts the quiet day too.
  const second = await setup();
  for (let i = 0; i < 5; i++) await second.counted(); // locked for 1 minute
  second.clock.t += 30_000;
  await second.refused('1 minute'); // refused during the lock, 30 seconds after the last counted try
  second.clock.t += DAY - 20_000; // more than a day after the last counted try, less than a day after the refused one
  await second.counted(); // the 6th
  await second.refused('2 minutes');
});

test('a valid token still works and does not reset the unknown-token count', async () => {
  const { clock, mkToken, whoami, counted, refused } = await setup();
  const valid = await mkToken('drafts');
  for (let i = 0; i < 5; i++) await counted();
  await refused('1 minute');
  assert.equal((await whoami(valid.token)).status, 200); // never refused by the lockout
  clock.t += MIN;
  assert.equal((await whoami(valid.token)).status, 200);
  await counted(); // the 6th: the valid token did not clear the count
  await refused('2 minutes');
});

test('the count of another address is unaffected when one address fades', async () => {
  const { clock, counted, refused, growPastFirstLock } = await setup();
  const OTHER = '192.168.1.6';
  await growPastFirstLock(HOME);
  await growPastFirstLock(OTHER);
  clock.t += 12 * HOUR;
  await counted(OTHER); // the other address keeps trying: its 7th
  clock.t += 12 * HOUR; // a quiet day for HOME, only half a day for OTHER
  for (let i = 0; i < 5; i++) await counted(HOME);
  await refused('1 minute', HOME);
  await counted(OTHER); // the 8th
  await refused('8 minutes', OTHER);
  await counted('192.168.1.7'); // a new address starts at nothing, as before
});

test('an address that never comes back is forgotten too, when any unknown token arrives a day later', async () => {
  const { clock, limiter, counted } = await setup();
  for (let i = 0; i < 5; i++) await counted('192.168.1.8');
  clock.t += DAY - MIN;
  await counted(HOME);
  assert.ok(!limiter.cleared.includes('bad-token:192.168.1.8')); // not quiet for a day yet
  clock.t += MIN;
  await counted(HOME);
  assert.ok(limiter.cleared.includes('bad-token:192.168.1.8')); // dropped, so the memory does not grow without limit
  assert.ok(!limiter.cleared.includes(`bad-token:${HOME}`)); // HOME tried a minute ago: kept
});

test('the login count does not fade: after 5 wrong passwords and a day, one more gives the 2-minute lock', async () => {
  const { clock, login, counted } = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await login('bad guess')).status, 401);
  assert.equal((await login()).status, 429);
  clock.t += DAY;
  await counted(); // an unknown token after the quiet day forgets only bad-token counts
  const wrong = await login('bad guess');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.error, 'Wrong password.');
  const locked = await login();
  assert.equal(locked.status, 429);
  assert.match(locked.json.error, /Try again in 2 minutes\./);
});
