// The login lockout: a right password forgives earlier typos, and a locked login says exactly how long to wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const MIN = 60_000;

function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(() => clock.t) });
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const login = (password = PW) => call('POST', '/api/auth/login', { password });
  const wrong = async (times: number) => { for (let i = 0; i < times; i++) assert.equal((await login('bad guess')).status, 401); };
  /** The right password is refused too while locked, and the reply is exactly this sentence. */
  const locked = async (wait: string) => {
    const r = await login();
    assert.equal(r.status, 429);
    assert.equal(r.json.error, `Too many wrong passwords. Try again in ${wait}.`);
  };
  return { clock, call, login, wrong, locked };
}

test('a right password clears the count of wrong ones', async () => {
  const { login, wrong } = setup();
  await wrong(4);
  assert.equal((await login()).status, 200);
  await wrong(4); // without the clear, the first of these would be the fifth and the next one refused
  assert.equal((await login()).status, 200);
});

test('five wrong passwords lock the login for 1 minute, and the right one works after the wait', async () => {
  const { clock, login, wrong, locked } = setup();
  await wrong(5);
  await locked('1 minute');
  clock.t += MIN - 1000; // one second left still counts as a whole minute
  await locked('1 minute');
  clock.t += 1000;
  assert.equal((await login()).status, 200);
});

test('more wrong passwords give a longer wait, said in minutes, until it has passed', async () => {
  const { clock, login, wrong, locked } = setup();
  await wrong(5);
  clock.t += MIN;
  await wrong(1);
  await locked('2 minutes');
  clock.t += 2 * MIN;
  await wrong(1);
  await locked('4 minutes');
  clock.t += 1000; // part of a minute is rounded up
  await locked('4 minutes');
  clock.t += 3 * MIN - 1000;
  await locked('1 minute');
  clock.t += MIN;
  assert.equal((await login()).status, 200);
});

test('the lockout messages for access tokens say 1 minute or several minutes too', async () => {
  const { clock, call, login } = setup();
  const mkToken = async (name: string) => { // each token is made from its own fresh sign-in
    const t = (await call('POST', '/api/tokens', { name, scope: 'full' }, { cookie: (await login()).cookie })).json.token as string;
    return (path: string, body: unknown) => call('POST', path, body, { authorization: `Bearer ${t}` });
  };
  const a = await mkToken('A'); const b = await mkToken('B'); const c = await mkToken('C');
  type Caller = typeof a;
  const guess = (t: Caller) => t('/api/auth/change-password', { current: 'wrong guess!!', next: 'another long password' });
  const refused = async (t: Caller, path: string, error: string) => {
    const r = await t(path, { current: 'wrong guess!!', name: 'one more' });
    assert.equal(r.status, 429);
    assert.equal(r.json.error, error);
  };
  const password = (wait: string) => `Too many wrong passwords. Try again in ${wait}.`;
  const own = (wait: string) => `This token is locked out after wrong passwords, so it cannot create tokens. Try again in ${wait}.`;
  const shared = (wait: string) => `Too many wrong passwords came from this address with several tokens, so no token here can create tokens for now. Try again in ${wait}, or create it in the app under Settings → Claude Code access.`;

  for (let i = 0; i < 5; i++) assert.equal((await guess(a)).status, 401);
  await refused(a, '/api/auth/change-password', password('1 minute'));
  await refused(a, '/api/tokens', own('1 minute'));
  clock.t += MIN;
  assert.equal((await guess(a)).status, 401);
  await refused(a, '/api/auth/change-password', password('2 minutes'));
  await refused(a, '/api/tokens', own('2 minutes'));

  // The whole address locks at its 15th wrong try: 7 from A, 5 from B and 3 from C, with A and B still locked.
  clock.t += 2 * MIN;
  assert.equal((await guess(a)).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await guess(b)).status, 401);
  for (let i = 0; i < 3; i++) assert.equal((await guess(c)).status, 401);
  await refused(c, '/api/tokens', shared('1 minute'));
  clock.t += MIN;
  assert.equal((await guess(b)).status, 401); // the 16th: A is still locked, B and the address are now for 2 minutes
  await refused(c, '/api/tokens', shared('2 minutes'));
});
