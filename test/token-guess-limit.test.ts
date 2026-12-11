// A signed-in browser cannot win extra guesses at the password by making access tokens: wrong current passwords sent
// with a token also count against the sign-in that made it (and a token made by a token belongs to the same sign-in).
// The per-token and per-address limits stay as they are. Only a "full" token may change the password or create tokens.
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
const SIGN_IN_LOCKED = (wait: string) => `The login that made this token is locked out after wrong passwords, so this token cannot create tokens. Try again in ${wait}.`;
const BROWSER_LOCKED = (wait: string) => `This login is locked out after wrong passwords, so it cannot create tokens. Try again in ${wait}.`;

async function setup() {
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const limiter = new LoginLimiter(() => clock.t);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter });
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const login = async () => {
    const res = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: PW }) });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie')!.split(';')[0];
  };
  /** Someone who may try the password: a browser (its login cookie) or a token. */
  type Who = { cookie: string } | { token: string };
  const headers = (w: Who): Record<string, string> => ('cookie' in w ? { cookie: w.cookie } : { authorization: `Bearer ${w.token}` });
  const change = (w: Who, current: string, next = NEW) => call('POST', '/api/auth/change-password', { current, next }, headers(w));
  const mint = (w: Who, scope = 'full') => call('POST', '/api/tokens', { name: `made ${Math.random()}`, scope }, headers(w));
  /** A new token made by this browser or token, ready to use. */
  const make = async (w: Who, scope = 'full') => {
    const r = await mint(w, scope);
    assert.equal(r.status, 201);
    return { token: r.json.token as string, id: r.json.id as string };
  };
  const wrongOnce = async (w: Who) => {
    const r = await change(w, 'wrong guess!!');
    assert.equal(r.status, 401);
    assert.equal(r.json.error, WRONG);
  };
  const refused = async (w: Who, wait: string) => {
    const r = await change(w, PW); // even the right password is refused while locked
    assert.equal(r.status, 429);
    assert.equal(r.json.error, locked(wait));
  };
  const keys = () => [...(limiter as unknown as { m: Map<string, unknown> }).m.keys()];
  return { auth, clock, limiter, call, login, change, mint, make, wrongOnce, refused, keys };
}

test('a full token\'s wrong current passwords count against the login that made it, and it is refused while that login is locked', async () => {
  const { auth, clock, login, change, mint, make, wrongOnce, refused } = await setup();
  const browser = { cookie: await login() };
  const t = await make(browser);
  for (let i = 0; i < 5; i++) await wrongOnce(t); // the token's own 5, which are also the login's 5
  await refused(t, '1 minute');
  await refused(browser, '1 minute'); // the browser that made it is locked too
  const fromBrowser = await mint(browser);
  assert.equal(fromBrowser.status, 429);
  assert.equal(fromBrowser.json.error, BROWSER_LOCKED('1 minute'));
  assert.ok(auth.check(PW), 'the password is unchanged');
  clock.t += MIN;
  const r = await change(browser, PW);
  assert.equal(r.status, 200, 'it works once the wait is over');
});

test('alternating between a browser and several of its tokens gives no more than the login\'s 5 free tries', async () => {
  const { auth, login, mint, make, wrongOnce, refused, change } = await setup();
  const browser = { cookie: await login() };
  const t1 = await make(browser); const t2 = await make(browser);
  const t3 = await make(t1); // a token made by a token belongs to the same login
  const t4 = await make(t3);
  const all = [browser, t1, t2, t3, t4];
  // 5 wrong tries spread over five senders: none of the tokens reaches its own 5, nor the address its 15.
  for (const w of all) await wrongOnce(w);
  // The 6th from any of them is refused, even with the right password, and none of them can make a way out.
  for (const w of all) await refused(w, '1 minute');
  const fromBrowser = await mint(browser);
  assert.equal(fromBrowser.status, 429);
  assert.equal(fromBrowser.json.error, BROWSER_LOCKED('1 minute'));
  for (const t of [t1, t2, t3, t4]) {
    const r = await mint(t);
    assert.equal(r.status, 429);
    assert.equal(r.json.error, SIGN_IN_LOCKED('1 minute'));
    assert.ok(!r.json.token, 'no token is given');
  }
  assert.ok(auth.check(PW), 'the password is unchanged');
  // A token from another login is not locked by any of this.
  const other = await make({ cookie: await login() });
  await wrongOnce(other);
  const ok = await change(other, PW);
  assert.equal(ok.status, 200);
  assert.ok(auth.check(NEW));
});

test('a token from another login keeps its own tries and does not lock this login either', async () => {
  const { login, make, wrongOnce, refused, change } = await setup();
  const phone = { cookie: await login() }; const laptop = { cookie: await login() };
  const fromPhone = await make(phone); const fromLaptop = await make(laptop);
  for (let i = 0; i < 4; i++) await wrongOnce(fromPhone); // the phone's login is at 4 of 5
  for (let i = 0; i < 4; i++) await wrongOnce(fromLaptop); // the laptop's is counted apart
  await wrongOnce(phone); // the phone's 5th
  await refused(fromPhone, '1 minute');
  await refused(phone, '1 minute');
  await wrongOnce(laptop); // the laptop's 5th: its own count was not touched by the phone's
  await refused(laptop, '1 minute');
  const fresh = { cookie: await login() }; // a new sign-in starts with its own 5
  const r = await change(fresh, PW);
  assert.equal(r.status, 200);
});

test('a right current password from a token clears the count of the login that made it', async () => {
  const { auth, login, make, wrongOnce, refused, change } = await setup();
  const browser = { cookie: await login() };
  const t = await make(browser);
  for (let i = 0; i < 4; i++) await wrongOnce(browser);
  // Right current password, new one too short: nothing changes, but the login's count starts afresh.
  const r = await change(t, PW, 'short');
  assert.equal(r.status, 400);
  assert.ok(auth.check(PW));
  for (let i = 0; i < 5; i++) await wrongOnce(browser); // without the clear, the second of these would be refused
  await refused(browser, '1 minute');
  await refused(t, '1 minute');
});

test('drafts, manager and admin tokens are still refused, and their tries add nothing to any count', async () => {
  const { login, call, make, wrongOnce, refused, change, mint, keys } = await setup();
  const browser = { cookie: await login() };
  for (const scope of ['drafts', 'manager', 'admin']) {
    const t = await make(browser, scope);
    for (let i = 0; i < 10; i++) {
      for (const r of [await change(t, 'wrong guess!!'), await change(t, PW), await mint(t)]) {
        assert.equal(r.status, 403, `${scope}: refused`);
        assert.equal(r.json.needs_scope, 'full');
        assert.equal(r.json.token_scope, scope);
      }
    }
    const list = await call('GET', '/api/tokens', undefined, { authorization: `Bearer ${t.token}` });
    assert.equal(list.status, 403);
  }
  assert.deepEqual(keys().filter((k) => k.startsWith('pw-')), [], 'no password count was started');
  // The browser that made them still has all 5 of its own tries.
  for (let i = 0; i < 5; i++) await wrongOnce(browser);
  await refused(browser, '1 minute');
});

test('a locked login\'s tokens work again after the wait, and revoking a token leaves the others as they were', async () => {
  const { clock, login, call, make, wrongOnce, refused, change, mint } = await setup();
  const browser = { cookie: await login() };
  const t1 = await make(browser); const t2 = await make(browser);
  for (let i = 0; i < 5; i++) await wrongOnce(i % 2 ? t1 : t2);
  await refused(t1, '1 minute');
  assert.equal((await call('DELETE', `/api/tokens/${t2.id}`, undefined, { cookie: (await login()) })).status, 200);
  await refused(t1, '1 minute'); // revoking another token does not unlock this login
  assert.equal((await call('GET', '/api/whoami', undefined, { authorization: `Bearer ${t1.token}` })).status, 200); // normal work goes on
  clock.t += MIN;
  assert.equal((await mint(t1)).status, 201);
  const r = await change(t1, PW);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
});
