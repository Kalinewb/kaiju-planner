// Wrong current passwords from a signed-in browser are limited too: a stolen login cannot guess the password freely.
// Each login counts on its own (keyed by a hash of its cookie). A token's tries count against itself, its address and
// the login that made it, so tokens do not buy a signed-in browser extra guesses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const NEW = 'another long password';
const MIN = 60_000;
const WRONG = 'Your current password is wrong.';
const locked = (wait: string) => `Too many wrong passwords. Try again in ${wait}.`;

async function setup() {
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const limiter = new LoginLimiter(() => clock.t);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter });
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const login = async () => { const r = await call('POST', '/api/auth/login', { password: PW }); assert.equal(r.status, 200); return r.cookie; };
  const change = (cookie: string, current: string, next = NEW) => call('POST', '/api/auth/change-password', { current, next }, { cookie });
  const wrong = async (cookie: string, times: number) => {
    for (let i = 0; i < times; i++) {
      const r = await change(cookie, 'wrong guess!!');
      assert.equal(r.status, 401);
      assert.equal(r.json.error, WRONG);
    }
  };
  const refused = async (cookie: string, current: string, wait: string) => {
    const r = await change(cookie, current);
    assert.equal(r.status, 429);
    assert.equal(r.json.error, locked(wait));
    assert.equal(r.cookie, '', 'no new login is given');
  };
  /** The password is still the old one: it logs in and the new one does not. */
  const unchanged = async () => {
    assert.equal((await call('POST', '/api/auth/login', { password: NEW })).status, 401);
    await login();
  };
  return { clock, limiter, call, login, change, wrong, refused, unchanged };
}

test('a signed-in browser is refused after 5 wrong current passwords, and the message says how long to wait', async () => {
  const { clock, login, wrong, refused, unchanged } = await setup();
  const browser = await login();
  await wrong(browser, 5);
  await refused(browser, 'wrong guess!!', '1 minute');
  clock.t += MIN;
  await wrong(browser, 1); // the next wrong one after the wait doubles it
  await refused(browser, 'wrong guess!!', '2 minutes');
  clock.t += MIN + 1000; // part of a minute is rounded up
  await refused(browser, 'wrong guess!!', '1 minute');
  await unchanged();
});

test('the right current password clears that browser\'s count of wrong ones', async () => {
  const { login, change, wrong, refused, unchanged } = await setup();
  const browser = await login();
  await wrong(browser, 4);
  // Right current password, new one too short: nothing changes, but the count starts afresh.
  const r = await change(browser, PW, 'short');
  assert.equal(r.status, 400);
  await wrong(browser, 4); // without the clear, the first of these would be the fifth and the next one refused
  await wrong(browser, 1); // the fifth since the clear
  await refused(browser, PW, '1 minute');
  await unchanged();
});

test('while locked, even the right current password is refused, and it works after the wait', async () => {
  const { clock, login, change, wrong, refused, unchanged } = await setup();
  const browser = await login();
  await wrong(browser, 5);
  await refused(browser, PW, '1 minute');
  await unchanged();
  clock.t += MIN;
  const r = await change(browser, PW);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.match(r.cookie, /^kaiju_session=.{20,}$/);
});

test('each signed-in browser has its own count, and the limiter never keeps the login cookie itself', async () => {
  const { limiter, login, change, wrong, refused } = await setup();
  const phone = await login(); const laptop = await login();
  await wrong(phone, 5);
  await refused(phone, PW, '1 minute');
  await wrong(laptop, 4); // the laptop's own count is not touched by the phone's
  const keys = [...(limiter as unknown as { m: Map<string, unknown> }).m.keys()];
  const value = (cookie: string) => cookie.split('=')[1];
  assert.ok(keys.length >= 2);
  for (const k of keys) for (const c of [phone, laptop]) assert.ok(!k.includes(value(c)), `the key ${k} holds a login cookie`);
  const r = await change(laptop, PW);
  assert.equal(r.status, 200);
});

test('a locked browser login cannot create a token to keep guessing with, and can again once the wait is over', async () => {
  const { clock, call, login, wrong, refused } = await setup();
  const browser = await login(); const other = await login();
  const make = (cookie: string, name: string) => call('POST', '/api/tokens', { name, scope: 'full' }, { cookie });
  await wrong(browser, 5);
  await refused(browser, PW, '1 minute');
  const mk = await make(browser, 'guesser');
  assert.equal(mk.status, 429);
  assert.equal(mk.json.error, 'This login is locked out after wrong passwords, so it cannot create tokens. Try again in 1 minute.');
  assert.ok(!mk.json.token, 'no token is given');
  // Another login that guessed nothing is not held back.
  assert.equal((await make(other, 'fine')).status, 201);
  const list = (await call('GET', '/api/tokens', undefined, { cookie: other })).json as { name: string }[];
  assert.deepEqual(list.map((t) => t.name), ['fine']);
  clock.t += MIN;
  const after = await make(browser, 'later');
  assert.equal(after.status, 201);
  assert.match(after.json.token, /.{20,}/);
});

test('a token made by a browser that is now locked is refused too, even with the right password; a token from another login keeps its own 5 tries', async () => {
  const { call, login, wrong, refused, unchanged } = await setup();
  const make = async (cookie: string) => (await call('POST', '/api/tokens', { name: 'Claude', scope: 'full' }, { cookie })).json.token as string;
  const guess = (token: string, current: string) => call('POST', '/api/auth/change-password', { current, next: NEW }, { authorization: `Bearer ${token}` });
  const mint = (token: string) => call('POST', '/api/tokens', { name: 'more', scope: 'full' }, { authorization: `Bearer ${token}` });
  const browser = await login();
  const t = await make(browser);

  // The browser locks itself, and the token it made is locked with it, even with the right current password.
  await wrong(browser, 5);
  await refused(browser, PW, '1 minute');
  const r = await guess(t, PW);
  assert.equal(r.status, 429);
  assert.equal(r.json.error, locked('1 minute'));
  const mk = await mint(t);
  assert.equal(mk.status, 429);
  assert.equal(mk.json.error, 'The login that made this token is locked out after wrong passwords, so this token cannot create tokens. Try again in 1 minute.');
  assert.ok(!mk.json.token, 'no token is given');
  await unchanged();

  // A token made from another login still has all 5 of its own free tries, then is locked, as before.
  const u = await make(await login());
  for (let i = 0; i < 5; i++) {
    const w = await guess(u, 'wrong guess!!');
    assert.equal(w.status, 401);
    assert.equal(w.json.error, WRONG);
  }
  const ru = await guess(u, PW);
  assert.equal(ru.status, 429);
  assert.equal(ru.json.error, locked('1 minute'));
  const mu = await mint(u);
  assert.equal(mu.status, 429);
  assert.equal(mu.json.error, 'This token is locked out after wrong passwords, so it cannot create tokens. Try again in 1 minute.');

  // A fresh browser login is not locked by that token's tries.
  const other = await login();
  await wrong(other, 4);
});
