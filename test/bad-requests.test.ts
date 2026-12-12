// Requests that are the caller's mistake get a plain 400 or 403 that says what to do, never "Something went wrong on
// the server." (500), and change nothing: a body that is not a JSON object (null, a list, text, a number, nothing),
// ids for reorder and relationships that are not text, and a write whose Origin cannot be read ("Origin: null").
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const NOT_AN_OBJECT = 'The request was not valid JSON. Send a JSON object.';
const BLOCKED = 'Blocked: this request came from another website, so it was refused and nothing was changed. Use the planner at its own address, or ask Claude Code to use its access token.';
const BAD: [string, string | undefined][] = [
  ['null', 'null'], ['cut-off JSON', '{'], ['empty body', ''], ['no body', undefined],
  ['a list', '[]'], ['a string', '"hello"'], ['a number', '7'],
];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const tokens = new ApiTokens(db);
  const bearer = (scope: string) => ({ authorization: `Bearer ${tokens.create(`${scope} bot`, scope).token}` });
  const raw = (m: string, p: string, body?: string, h: Record<string, string> = {}) =>
    app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...h }, body });
  const login = await raw('POST', '/api/auth/login', JSON.stringify({ password: PW }));
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const ids = ['One', 'Two', 'Three'].map((name) => store.create({ kind: 'feature', project_id: pid, data: { name } }).id);
  const order = () => store.list({ project_id: pid, kind: 'feature' }).map((e) => e.id);
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { store, auth, raw, cookie, bearer, pid, ids, order, count };
}

async function assertRefused(r: Response, status: number, error: string, what: string) {
  assert.equal(r.status, status, what);
  assert.equal((await r.json() as { error: string }).error, error, what);
}

test('a body that is not a JSON object gets a plain 400 on the routes that read one, and nothing changes', async () => {
  const s = await setup();
  const [fid] = s.ids;
  const routes = [
    '/api/auth/change-password', `/api/entities/${fid}/comments`, `/api/projects/${s.pid}/approve-many`,
    '/api/tokens', '/api/ai/settings', '/api/ai/chat', '/api/ai/suggest-links',
  ];
  const before = { comments: s.count('comments'), tokens: s.count('api_tokens'), history: s.count('history') };
  for (const [who, h] of [['the owner', { cookie: s.cookie }], ['a full token', s.bearer('full')]] as const)
    for (const p of routes)
      for (const [name, body] of BAD) await assertRefused(await s.raw('POST', p, body, h), 400, NOT_AN_OBJECT, `${who}: POST ${p}, ${name}`);
  assert.equal(s.count('comments'), before.comments);
  assert.equal(s.count('api_tokens'), before.tokens + 1, 'only the full token made above');
  assert.equal(s.store.get(fid).approved, null);
  assert.ok(s.auth.check(PW), 'the password is unchanged');
});

test('a login whose body is not a JSON object gets a plain 400, starts no session and is not counted as a wrong password', async () => {
  const s = await setup();
  for (const [name, body] of BAD) {
    const r = await s.raw('POST', '/api/auth/login', body);
    assert.equal(r.headers.get('set-cookie'), null, name);
    await assertRefused(r, 400, NOT_AN_OBJECT, `login, ${name}`);
  }
  // Seven unreadable bodies are more than the free wrong tries, yet the right password still logs in at once.
  assert.equal((await s.raw('POST', '/api/auth/login', JSON.stringify({ password: PW }))).status, 200);
});

test('an unreadable body to change the password is not counted as a wrong guess, for a token or a login', async () => {
  const s = await setup();
  const token = s.bearer('full');
  for (const h of [token, { cookie: s.cookie }])
    for (const [name, body] of BAD) await assertRefused(await s.raw('POST', '/api/auth/change-password', body, h), 400, NOT_AN_OBJECT, name);
  const r = await s.raw('POST', '/api/auth/change-password', JSON.stringify({ current: PW, next: 'another long password' }), token);
  assert.equal(r.status, 200);
  assert.ok(s.auth.check('another long password'));
});

test('a new token whose body is not an object gets the plain message, not the server\'s own words', async () => {
  const s = await setup();
  const r = await s.raw('POST', '/api/tokens', 'null', { cookie: s.cookie });
  const { error } = await r.json() as { error: string };
  assert.equal(r.status, 400);
  assert.equal(error, NOT_AN_OBJECT);
  assert.doesNotMatch(error, /Cannot read|null|undefined/);
});

test('reorder: ids that are not a list of text get a plain 400 and nothing moves', async () => {
  const s = await setup();
  const [a, b, c] = s.ids;
  const wrong: [string, unknown][] = [
    ['no ids', {}], ['ids is null', { ids: null }], ['ids is text', { ids: a }], ['ids is an object', { ids: { 0: c } }],
    ['an id is an object', { ids: [c, {}, a] }], ['an id is a list', { ids: [c, [b], a] }],
    ['an id is a number', { ids: [c, 2, a] }], ['an id is null', { ids: [c, null, a] }],
  ];
  for (const [who, h] of [['the owner', { cookie: s.cookie }], ['an admin token', s.bearer('admin')]] as const) {
    for (const [name, body] of wrong) {
      const r = await s.raw('POST', '/api/reorder', JSON.stringify(body), h);
      await assertRefused(r, 400, 'Send the items in their new order as "ids", a list of record ids written as text. Nothing was moved.', `${who}, ${name}`);
      assert.deepEqual(s.order(), [a, b, c], `${who}, ${name}`);
    }
  }
  // A good list still works, and so does an empty one.
  assert.equal((await s.raw('POST', '/api/reorder', JSON.stringify({ ids: [c, b, a] }), { cookie: s.cookie })).status, 200);
  assert.deepEqual(s.order(), [c, b, a]);
  assert.equal((await s.raw('POST', '/api/reorder', JSON.stringify({ ids: [] }), { cookie: s.cookie })).status, 200);
});

test('links: from_id and to_id that are not text get a plain 400 and no relationship is saved', async () => {
  const s = await setup();
  const [a, b] = s.ids;
  const ok = { project_id: s.pid, from_id: a, to_id: b, type: 'related' };
  const wrong: [string, unknown][] = [
    ['no from_id', { ...ok, from_id: undefined }], ['no to_id', { ...ok, to_id: undefined }],
    ['from_id is an object', { ...ok, from_id: {} }], ['to_id is a list', { ...ok, to_id: [b] }],
    ['from_id is a number', { ...ok, from_id: 7 }], ['to_id is null', { ...ok, to_id: null }],
  ];
  const callers = [['the owner', { cookie: s.cookie }], ['a full token', s.bearer('full')], ['a drafts token', s.bearer('drafts')]] as const;
  for (const [who, h] of callers)
    for (const [name, body] of wrong)
      await assertRefused(await s.raw('POST', '/api/links', JSON.stringify(body), h), 400,
        'Say which two records to connect: "from_id" and "to_id" must each be a record\'s id, written as text. Nothing was saved.', `${who}, ${name}`);
  assert.equal(s.count('links'), 0);
  // A good relationship is still saved, and an id that is text but no record is still "Not found".
  assert.equal((await s.raw('POST', '/api/links', JSON.stringify(ok), { cookie: s.cookie })).status, 201);
  assert.equal((await s.raw('POST', '/api/links', JSON.stringify({ ...ok, to_id: 'no-such-record' }), { cookie: s.cookie })).status, 404);
});

test('a write with "Origin: null" or an unreadable Origin gets the plain 403, and nothing is stored', async () => {
  const s = await setup();
  const before = s.count('entities');
  const add = JSON.stringify({ kind: 'task', project_id: s.pid, data: { name: 'Sneaky' } });
  for (const origin of ['null', 'not a web address', 'http://', 'file://']) {
    for (const host of ['kaiju.example', '']) {
      const what = `Origin: ${origin}, Host: "${host}"`;
      const login = await s.raw('POST', '/api/auth/login', JSON.stringify({ password: PW }), { origin, host });
      assert.equal(login.headers.get('set-cookie'), null, `no session is started: ${what}`);
      await assertRefused(login, 403, BLOCKED, `login, ${what}`);
      for (const [who, h] of [['the owner', { cookie: s.cookie }], ['an admin token', s.bearer('admin')]] as const) {
        await assertRefused(await s.raw('POST', '/api/entities', add, { ...h, origin, host }), 403, BLOCKED, `${who} POST, ${what}`);
        await assertRefused(await s.raw('DELETE', `/api/entities/${s.ids[0]}?force=1&reason=sneaky`, undefined, { ...h, origin, host }), 403, BLOCKED, `${who} DELETE, ${what}`);
      }
    }
  }
  assert.equal(s.count('entities'), before);
  // Reading is not a write: it still works with Origin: null, and a write from the app's own address still goes through.
  assert.equal((await s.raw('GET', '/api/entities', undefined, { cookie: s.cookie, origin: 'null', host: 'kaiju.example' })).status, 200);
  assert.equal((await s.raw('POST', '/api/entities', add, { cookie: s.cookie, origin: 'http://kaiju.example', host: 'kaiju.example' })).status, 201);
});
