// KAIJU_SESSION_DAYS: an empty, non-number, negative or too large value must never break logging in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter, sessionDaysNotice } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PASSWORD = 'correct horse battery';

/** The app as server/index.ts builds it from the KAIJU_SESSION_DAYS text. */
function setup(setting: string) {
  const db = openDb(':memory:');
  const auth = new Auth(db, Number(setting));
  auth.setPassword(PASSWORD);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (method: string, path: string, o: { body?: unknown; cookie?: string } = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', cookie: o.cookie ?? '' },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { status: res.status, setCookie, cookie: setCookie.split(';')[0] };
  };
  const status = async (cookie: string) => (await call('GET', '/api/entities', { cookie })).status;
  return { auth, call, status };
}

const CASES: [label: string, setting: string, days: number][] = [
  ['empty (0)', '', 14],
  ['not a number', 'two weeks', 14],
  ['negative', '-3', 14],
  ['zero', '0', 14],
  ['too large', '3650', 400],
  ['the longest allowed', '400', 400],
  ['a few days', '2', 2],
  ['half a day', '0.5', 0.5],
];

for (const [label, setting, days] of CASES) {
  test(`session days ${label} (${JSON.stringify(setting)}): login answers 200 with a ${days}-day cookie that opens the app`, async () => {
    const { auth, call, status } = setup(setting);
    assert.equal(auth.sessionDays, days);
    const r = await call('POST', '/api/auth/login', { body: { password: PASSWORD } });
    assert.equal(r.status, 200);
    assert.match(r.setCookie, new RegExp(`Max-Age=${days * 86_400}(;|$)`));
    assert.equal(await status(r.cookie), 200);
  });
}

test('session days 3650: changing the password answers 200 and the new cookie opens the app', async () => {
  const { call, status } = setup('3650');
  const old = (await call('POST', '/api/auth/login', { body: { password: PASSWORD } })).cookie;
  const r = await call('POST', '/api/auth/change-password', { cookie: old, body: { current: PASSWORD, next: 'a brand new password' } });
  assert.equal(r.status, 200);
  assert.match(r.setCookie, /Max-Age=34560000(;|$)/);
  assert.equal(await status(r.cookie), 200);
  assert.equal(await status(old), 401);
});

test('session days: the start-up log says which number of days is used only when the setting is replaced or capped', () => {
  assert.equal(sessionDaysNotice(undefined), null);
  assert.equal(sessionDaysNotice('2'), null);
  assert.equal(sessionDaysNotice('400'), null);
  assert.equal(sessionDaysNotice('0.5'), null);
  assert.equal(sessionDaysNotice('3650'), 'KAIJU_SESSION_DAYS is 3650, which is longer than the 400 days a login can last, so logins last 400 days.');
  assert.equal(sessionDaysNotice(''), 'KAIJU_SESSION_DAYS is empty, which is not a number of days above 0, so logins last 14 days.');
  assert.equal(sessionDaysNotice('two weeks'), 'KAIJU_SESSION_DAYS is "two weeks", which is not a number of days above 0, so logins last 14 days.');
  assert.equal(sessionDaysNotice('-3'), 'KAIJU_SESSION_DAYS is "-3", which is not a number of days above 0, so logins last 14 days.');
  assert.equal(sessionDaysNotice('0'), 'KAIJU_SESSION_DAYS is "0", which is not a number of days above 0, so logins last 14 days.');
});
