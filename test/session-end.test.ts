// Ending a session: the Log out button, POST /api/auth/logout, expiry, and the cookie and reply headers.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { createUnsaved } from '../web/src/unsaved.ts';
import { finishLogOut, LOG_OUT_FAILED } from '../web/src/log-out.ts';

const PASSWORD = 'correct horse battery';

function setup(days?: number) {
  const db = openDb(':memory:');
  const auth = new Auth(db, days);
  auth.setPassword(PASSWORD);
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (method: string, path: string, o: { body?: unknown; cookie?: string; proto?: 'http' | 'https'; headers?: Record<string, string> } = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': o.proto ?? 'http', cookie: o.cookie ?? '', ...o.headers },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { status: res.status, headers: res.headers, setCookie, cookie: setCookie.split(';')[0] };
  };
  const login = async (proto?: 'http' | 'https') => {
    const r = await call('POST', '/api/auth/login', { body: { password: PASSWORD }, proto });
    assert.equal(r.status, 200);
    return r;
  };
  const status = async (cookie: string) => (await call('GET', '/api/entities', { cookie })).status;
  return { call, login, status };
}

test('session end: after logout the old cookie gets 401, and another login still works', async () => {
  const { call, login, status } = setup();
  const phone = (await login()).cookie;
  const laptop = (await login()).cookie;
  assert.notEqual(phone, laptop);
  assert.equal(await status(phone), 200);

  const out = await call('POST', '/api/auth/logout', { cookie: phone });
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /^kaiju_session=;/);
  assert.match(out.setCookie, /Max-Age=0/);

  // The old cookie is dead on the server, even if a browser (or a thief) still sends it.
  assert.equal(await status(phone), 401);
  assert.equal(await status(laptop), 200);
  assert.equal(await status((await login()).cookie), 200);
});

for (const days of [undefined, 2]) {
  test(`session end: a session past its expiry gets 401 (${days ?? 'default 14'} days)`, async (t) => {
    const start = Date.parse('2026-01-01T00:00:00Z');
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const { login, status } = setup(days);
    const { cookie, setCookie } = await login();
    const life = (days ?? 14) * 86_400;
    assert.match(setCookie, new RegExp(`Max-Age=${life};`));

    t.mock.timers.setTime(start + life * 1000 - 1);
    assert.equal(await status(cookie), 200);
    t.mock.timers.setTime(start + life * 1000);
    assert.equal(await status(cookie), 401);
    t.mock.timers.setTime(start + life * 1000 + 86_400_000);
    assert.equal(await status(cookie), 401);
  });
}

for (const proto of ['https', 'http'] as const) {
  test(`session end: login and change-password cookies are HttpOnly and SameSite=Strict over ${proto}`, async () => {
    const { call, login } = setup();
    const first = await login(proto);
    const changed = await call('POST', '/api/auth/change-password', { cookie: first.cookie, proto, body: { current: PASSWORD, next: 'another long password' } });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.cookie, first.cookie);
    for (const { setCookie } of [first, changed]) {
      const [value, ...flags] = setCookie.split(';').map((x) => x.trim());
      assert.match(value, /^kaiju_session=.{20,}$/);
      assert.ok(flags.includes('HttpOnly'), setCookie);
      assert.ok(flags.includes('SameSite=Strict'), setCookie);
      assert.ok(flags.includes('Path=/'), setCookie);
      // A Secure cookie would never come back over plain HTTP, so the home network could not log in.
      assert.equal(flags.includes('Secure'), proto === 'https', setCookie);
    }
  });
}

test('session end: API replies forbid framing, referrers, type guessing and caching', async () => {
  const { call, login } = setup();
  const entered = await login();
  const { cookie } = entered;
  const replies = {
    login: entered,
    status: await call('GET', '/api/auth/status'),
    refused: await call('GET', '/api/entities'),
    allowed: await call('GET', '/api/entities', { cookie }),
    missing: await call('GET', '/api/entities/nothing-here', { cookie }),
    crossSite: await call('POST', '/api/entities', { cookie, body: {}, headers: { origin: 'https://evil.example', host: 'planner.local' } }),
    logout: await call('POST', '/api/auth/logout', { cookie }),
  };
  assert.deepEqual([replies.refused.status, replies.allowed.status, replies.missing.status, replies.crossSite.status], [401, 200, 404, 403]);
  for (const [name, { headers }] of Object.entries(replies)) {
    assert.equal(headers.get('x-frame-options'), 'DENY', name);
    assert.equal(headers.get('referrer-policy'), 'same-origin', name);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', name);
    assert.equal(headers.get('cache-control'), 'no-store', name);
  }
});

// The web app's log-out step, with the real request code and the real record of unsaved forms.
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Presses "Log out" with a changed form on screen, and chooses "Discard changes" when asked. */
async function pressLogOut() {
  const unsaved = createUnsaved();
  unsaved.add({ panel: null, dirty: true });
  const did: string[] = [];
  let done: Promise<void> | undefined;
  unsaved.leave({ by: 'leaving the app' }, () => {
    done = finishLogOut({
      logout: api.logout,
      discard: () => { did.push('discard'); unsaved.discardAll(); },
      leave: () => { did.push('leave'); },
      fail: (message) => { did.push(message); },
    });
  });
  assert.equal(done, undefined, 'it asks about unsaved changes before logging out');
  unsaved.pending()!.leave();
  await done;
  return { did, stillUnsaved: unsaved.mustAsk({ by: 'leaving the app' }) };
}

test('web log-out: success logs out, then discards the forms and leaves the page', async () => {
  const sent: string[] = [];
  globalThis.fetch = async (url, init) => { sent.push(`${init?.method} ${url}`); return new Response('{"ok":true}'); };
  assert.deepEqual(await pressLogOut(), { did: ['discard', 'leave'], stillUnsaved: false });
  assert.deepEqual(sent, ['POST /api/auth/logout']);
});

const failures: [string, typeof fetch][] = [
  ['the planner cannot be reached', async () => { throw new TypeError('Failed to fetch'); }],
  ['a proxy answers with its own error page', async () => new Response('<h1>502 Bad Gateway</h1>', { status: 502 })],
  ['the planner answers with an error', async () => new Response('{"error":"Something went wrong on the server."}', { status: 500 })],
];
for (const [when, answer] of failures) {
  test(`web log-out: when ${when}, it says so and keeps the page and the unsaved form`, async () => {
    globalThis.fetch = answer;
    assert.deepEqual(await pressLogOut(), { did: [LOG_OUT_FAILED], stillUnsaved: true });
  });
}

test('web log-out: the message says the person is still logged in and to try again', () => {
  assert.match(LOG_OUT_FAILED, /still logged in/);
  assert.match(LOG_OUT_FAILED, /try again/);
});

test('web log-out: the app\'s Log out buttons use this step and show its message as an error', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  const step = /const logOut = [\s\S]*?\n}\)\);\n/.exec(app)![0];
  assert.match(step, /unsaved\.leave\(\{ by: 'leaving the app' \}, \(\) => finishLogOut\(\{/);
  assert.match(step, /logout: api\.logout,/);
  assert.match(step, /discard: unsaved\.discardAll,/);
  assert.match(step, /location\.href = '\/'/);
  assert.match(step, /toast\(message, \{ tone: 'bad'/);
  assert.match(app, /<ToastHost \/>/);
});
