import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { validateTeamActivity } from '../shared/teamActivity.ts';

const helper = { handle: '@lead', state: 'working', doing: 'Reviewing the backlog', since: '2026-01-31T14:00:00Z', last: 'Merged search', last_at: '2026-01-31T13:00:00Z' };
const activity = (more: Record<string, unknown> = {}) => ({ generated_at: '2026-01-31T14:05:00Z', helpers: [helper], ...more });

async function setup({ on = true } = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  let cookie = '';
  const req = async (method: string, path: string, body?: unknown, hdr?: Record<string, string>) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...(hdr ?? { cookie }) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: JSON.parse(text) };
  };
  cookie = (await req('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie;
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const turn = (body: Record<string, boolean>) => req('POST', '/api/experimental', body);
  if (on) assert.equal((await turn({ team_page: true, team_live: true })).status, 200);
  const send = (body: unknown = activity(), hdr?: Record<string, string>, id = pid) => req('POST', `/api/projects/${id}/team-activity`, body, hdr);
  const read = (hdr?: Record<string, string>, id = pid) => req('GET', `/api/projects/${id}/team-activity`, undefined, hdr);
  const token = async (scope: string) => ({ authorization: `Bearer ${(await req('POST', '/api/tokens', { name: scope, scope })).json.token}` });
  const count = (table: 'team_activity' | 'history') => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const settings = async () => (await req('GET', '/api/experimental')).json;
  return { db, store, req, pid, turn, send, read, token, count, settings };
}

test('team activity: off by default, and nothing is stored while off', async () => {
  const { send, read, turn, count, settings } = await setup({ on: false });
  assert.equal((await settings()).team_live, false);
  for (const switches of [{}, { team_page: true }]) {
    await turn({ team_page: false, ...switches });
    const sent = await send(), got = await read();
    assert.equal(sent.status, 409);
    assert.equal(got.status, 404);
    for (const r of [sent, got]) {
      assert.equal(r.json.code, 'off');
      assert.match(r.json.error, /turned off\. Turn it on in Settings, Experimental\./);
    }
    assert.equal(count('team_activity'), 0);
  }
});

test('team activity: needs a login', async () => {
  const { send, read, count } = await setup();
  assert.equal((await send(activity(), {})).status, 401);
  assert.equal((await read({})).status, 401);
  assert.equal(count('team_activity'), 0);
});

for (const scope of ['drafts', 'manager']) {
  test(`team activity: a ${scope} token cannot send it, and can read it`, async () => {
    const { send, read, token, count } = await setup();
    const hdr = await token(scope);
    const r = await send(activity(), hdr);
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.match(r.json.error, /this needs "admin"/);
    assert.equal(count('team_activity'), 0);
    await send();
    assert.equal((await read(hdr)).status, 200);
  });
}

for (const scope of ['admin', 'full']) {
  test(`team activity: the ${scope} power level can send and read, and five sends add no history line`, async () => {
    const { send, read, token, count } = await setup();
    const hdr = await token(scope);
    const before = count('history');
    for (let i = 0; i < 5; i++) assert.equal((await send(activity(), hdr)).status, 200);
    assert.equal((await read(hdr)).status, 200);
    assert.equal(count('history'), before);
  });
}

test('team activity: nothing yet, then a new one replaces the last', async () => {
  const { send, read, count } = await setup();
  const none = await read();
  assert.equal(none.status, 404);
  assert.equal(none.json.code, 'nothing_yet');
  const sent = await send();
  assert.equal(sent.status, 200);
  assert.deepEqual((await read()).json, { received_at: sent.json.received_at, activity: activity() });
  await send(activity({ helpers: [] }));
  assert.deepEqual((await read()).json.activity.helpers, []);
  assert.equal(count('team_activity'), 1);
});

test('team activity: an unknown project is 404', async () => {
  const { send, read } = await setup();
  for (const r of [await send(activity(), undefined, 'nope'), await read(undefined, 'nope')]) {
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'no_project');
  }
});

test('team activity: over 64 KB is 413 in plain words', async () => {
  const { send, count } = await setup();
  const r = await send(activity({ padding: 'x'.repeat(70 * 1024) }));
  assert.equal(r.status, 413);
  assert.match(r.json.error, /over 64 KB.*try again/);
  assert.equal(count('team_activity'), 0);
});

test('team activity: a body that cannot be used is 400, and the earlier one stays', async () => {
  const { send, read } = await setup();
  await send();
  for (const body of ['not json', '[]', 'null', activity({ generated_at: undefined }), activity({ generated_at: 'soon' }), activity({ generated_at: 5 })]) {
    const r = await send(body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.match((await send(activity({ generated_at: undefined }))).json.error, /Add "generated_at".*send it again/);
  assert.deepEqual((await read()).json.activity, activity());
});

test('team activity: turning either switch off deletes it, and the page switch also turns this one off', async () => {
  const { send, turn, count, settings } = await setup();
  await send();
  assert.equal((await turn({ team_live: false })).status, 200);
  assert.equal(count('team_activity'), 0);
  assert.equal((await settings()).team_page, true);
  await turn({ team_live: true });
  await send();
  assert.equal((await turn({ team_page: false })).status, 200);
  assert.equal(count('team_activity'), 0);
  assert.equal((await settings()).team_live, false);
});

test('team activity: another switch leaves it alone', async () => {
  const { send, turn, count } = await setup();
  await send();
  await turn({ chat: true });
  await turn({ team_page: true });
  assert.equal(count('team_activity'), 1);
});

test('team activity: it cannot be turned on while the AI team page is off, and then nothing changes', async () => {
  const { turn, settings, send, count } = await setup({ on: false });
  const before = await settings();
  const refused: Record<string, boolean>[] = [{ team_live: true }, { team_live: true, chat: true }, { team_page: false, team_live: true }];
  for (const body of refused) {
    const r = await turn(body);
    assert.equal(r.status, 409, JSON.stringify(body));
    assert.equal(r.json.error, 'Turn on the AI team page first, then this.');
    assert.deepEqual(await settings(), before);
  }
  assert.equal((await turn({ team_page: true, team_live: true })).status, 200);
  await send();
  assert.equal((await turn({ team_page: false, team_live: true })).status, 409); // refused whole: nothing is deleted
  assert.equal(count('team_activity'), 1);
  assert.equal((await settings()).team_page, true);
});

test('team activity: deleting a project removes only its row, and it is in no export', async () => {
  const { store, send, count, db, pid, req } = await setup();
  const other = store.create({ kind: 'project', data: { name: 'Q' } }).id;
  await send();
  await send(activity(), undefined, other);
  assert.doesNotMatch(JSON.stringify((await req('GET', `/api/export?project_id=${pid}`)).json), /Reviewing the backlog/);
  store.remove(pid, false);
  assert.equal(count('team_activity'), 1);
  assert.ok(db.prepare('SELECT 1 FROM team_activity WHERE project_id = ?').get(other));
});

test('validateTeamActivity: only known fields, capped, secrets hidden, unknown states idle', () => {
  const long = 'a'.repeat(600);
  const out = validateTeamActivity({
    generated_at: '2026-01-31T14:05:00Z', extra: 1,
    helpers: [
      { handle: long, state: 'waiting', doing: long, since: long, last: long, last_at: long, extra: 1 },
      { handle: 'qa', state: 'working', doing: 'using kpt_abc123DEF456', last: 'key sk-ant-api03-abc' },
      'not a helper',
      ...Array.from({ length: 40 }, () => ({ state: 'sleeping' })),
    ],
  });
  assert.deepEqual(Object.keys(out), ['generated_at', 'helpers']);
  assert.equal(out.helpers.length, 30);
  const [first, second, third] = out.helpers;
  assert.deepEqual(Object.keys(first), ['handle', 'state', 'doing', 'since', 'last', 'last_at']);
  assert.equal(first.state, 'idle');
  assert.equal(third.state, 'idle');
  assert.equal(first.doing.length, 500);
  for (const v of [first.handle, first.since, first.last, first.last_at]) assert.equal(v.length, 300);
  for (const v of [first.doing, first.last]) assert.ok(v.endsWith('… (shortened)'));
  assert.equal(second.state, 'working');
  assert.equal(second.doing, 'using [hidden]');
  assert.equal(second.last, 'key [hidden]');
  assert.deepEqual(validateTeamActivity({ generated_at: '2026-01-31', helpers: 'none' }).helpers, []);
});
