// Changing the password from a logged-in browser: what a refusal leaves alone, and what success ends and starts.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api, ApiError, setUnauthorizedHandler } from '../web/src/api.ts';

const OLD = 'correct horse battery';
const NEW = 'twelve chars'; // exactly the shortest password allowed
const SHORT = NEW.slice(1);
const WRONG = 'Your current password is wrong.';
const TOO_SHORT = 'The new password must be at least 12 characters.';

/** The in-process app with two browsers logged in. */
async function setup(proto: 'http' | 'https' = 'http') {
  const db = openDb(':memory:');
  const auth = new Auth(db);
  auth.setPassword(OLD);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (method: string, path: string, o: { body?: unknown; cookie?: string } = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': proto, cookie: o.cookie ?? '' },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { status: res.status, body: await res.json() as { error?: string; ok?: boolean }, setCookie, cookie: setCookie.split(';')[0] };
  };
  const login = (password: string) => call('POST', '/api/auth/login', { body: { password } });
  const status = async (cookie: string) => (await call('GET', '/api/entities', { cookie })).status;
  const change = (cookie: string, current: string, next: string) => call('POST', '/api/auth/change-password', { cookie, body: { current, next } });
  const phone = (await login(OLD)).cookie;
  const laptop = (await login(OLD)).cookie;
  assert.notEqual(phone, laptop);
  assert.deepEqual([await status(phone), await status(laptop)], [200, 200]);

  /** Both browsers stay logged in, the old password still logs in and the refused one does not. */
  const unchanged = async (refused: string) => {
    assert.deepEqual([await status(phone), await status(laptop)], [200, 200]);
    assert.equal((await login(refused)).status, 401);
    assert.equal((await login(OLD)).status, 200);
  };
  return { app, call, login, status, change, phone, laptop, unchanged };
}

test('change password: a wrong current password is refused and changes nothing', async () => {
  const { change, phone, unchanged } = await setup();
  const r = await change(phone, 'wrong guess!!', NEW);
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: WRONG });
  assert.equal(r.setCookie, '');
  await unchanged(NEW);
});

test('change password: a new password under 12 characters is refused and changes nothing', async () => {
  const { change, phone, unchanged } = await setup();
  assert.equal(SHORT.length, 11);
  const r = await change(phone, OLD, SHORT);
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: TOO_SHORT });
  assert.equal(r.setCookie, '');
  await unchanged(SHORT);
});

for (const proto of ['http', 'https'] as const) {
  test(`change password: success over ${proto} gives a new cookie, ends the old logins and swaps the password`, async () => {
    const { login, status, change, phone, laptop } = await setup(proto);
    const r = await change(phone, OLD, NEW);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });

    const [value, ...flags] = r.setCookie.split(';').map((x) => x.trim());
    assert.match(value, /^kaiju_session=.{20,}$/);
    assert.ok(flags.includes('HttpOnly'), r.setCookie);
    assert.ok(flags.includes('SameSite=Strict'), r.setCookie);
    assert.equal(flags.includes('Secure'), proto === 'https', r.setCookie);
    assert.ok(![phone, laptop].includes(r.cookie));

    assert.equal(await status(r.cookie), 200);
    assert.deepEqual([await status(phone), await status(laptop)], [401, 401]);
    assert.equal((await login(OLD)).status, 401);
    const again = await login(NEW);
    assert.equal(again.status, 200);
    assert.equal(await status(again.cookie), 200);
  });
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setUnauthorizedHandler(() => {}); });

test('change password in the web app: a wrong current password shows the planner\'s words and keeps you logged in', async () => {
  const { app, phone, unchanged } = await setup();
  let cookie = phone;
  globalThis.fetch = (async (url: string, init: RequestInit) => app.request(url, {
    ...init, headers: { ...init.headers as Record<string, string>, cookie },
  })) as typeof fetch;
  let thrownOut = 0;
  setUnauthorizedHandler(() => { thrownOut++; });

  await assert.rejects(api.changePassword('wrong guess!!', NEW), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 401);
    assert.equal(e.message, WRONG);
    return true;
  });
  assert.equal(thrownOut, 0, 'the owner is not sent to the login screen');
  await unchanged(NEW);

  // The handler is really listening: a login that has ended does call it.
  cookie = 'kaiju_session=ended';
  await assert.rejects(api.list({}), ApiError);
  assert.equal(thrownOut, 1);
});
