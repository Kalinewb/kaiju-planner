import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { validateTeamReport, TeamReportError, TEAM_REPORT_MAX_BYTES } from '../shared/teamReport.ts';

const KPT = 'kpt_abc123DEF456ghi789JKL012mno';
const SK = 'sk-ant-api03-AbC_123-xyz';
const BEARER = 'eyJhbGciOi.eyJzdWIiOiIx.c2ln+/=';

const report = (more: Record<string, unknown> = {}) => ({
  generated_at: '2026-01-31T15:00:00Z',
  roles: [{ handle: 'engineer', name: 'Engineer', job: 'Builds', model: 'Sonnet', now: 'Search', last_result: 'Login', last_at: '2026-01-31T14:00:00Z' }],
  tasks: [{ id: 'T-1', title: 'Add search', status: 'running', holder: 'Engineer', bar: 'new feature' }],
  feed: [{ at: '2026-01-31T14:55:00Z', from: 'Lead', text: 'Search is next.' }],
  standup: 'Today: search.',
  scorecard: [{ label: 'Tests', value: 'all passing', ok: true }],
  needs_you: [{ text: 'Include comments?', at: '2026-01-31T14:50:00Z' }],
  ...more,
});

async function setup({ on = true } = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  let cookie = '';
  const req = async (method: string, path: string, body?: unknown, hdr?: Record<string, string>) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...(hdr ?? { cookie }) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', text, json: JSON.parse(text) };
  };
  cookie = (await req('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie;
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const turn = async (team_page: boolean) => assert.equal((await req('POST', '/api/experimental', { team_page })).status, 200);
  if (on) await turn(true);
  const send = (body: unknown = report(), hdr?: Record<string, string>, id = pid) => req('POST', `/api/projects/${id}/team-report`, body, hdr);
  const read = (hdr?: Record<string, string>, id = pid) => req('GET', `/api/projects/${id}/team`, undefined, hdr);
  const token = async (scope: string) => ({ authorization: `Bearer ${(await req('POST', '/api/tokens', { name: scope, scope })).json.token}` });
  const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n;
  return { db, store, req, pid, turn, send, read, token, rows };
}

test('team report: needs a login', async () => {
  const { send, read, rows } = await setup();
  assert.equal((await send(report(), {})).status, 401);
  assert.equal((await read({})).status, 401);
  assert.equal(rows(), 0);
});

test('team report: the owner can send one and read it back', async () => {
  const { send, read } = await setup();
  const sent = await send();
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.json.counts, { roles: 1, tasks: 1, messages: 1 });
  const got = await read();
  assert.equal(got.status, 200);
  assert.deepEqual(got.json, { received_at: sent.json.received_at, report: report() });
  assert.ok(!Number.isNaN(Date.parse(got.json.received_at)));
});

for (const scope of ['drafts', 'manager']) {
  test(`team report: a ${scope} token is refused with the level it needs, and stores nothing`, async () => {
    const { send, read, token, rows } = await setup();
    const hdr = await token(scope);
    const r = await send(report(), hdr);
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.match(r.json.error, /this needs "admin"/);
    assert.equal(rows(), 0);
    await send();
    assert.equal((await read(hdr)).status, 200); // reading is like reading anything else
  });
}

for (const scope of ['admin', 'full']) {
  test(`team report: the ${scope} power level can send and read, and the history says it in plain words`, async () => {
    const { send, read, token, db } = await setup();
    const hdr = await token(scope);
    assert.equal((await send(report(), hdr)).status, 200);
    assert.equal((await read(hdr)).status, 200);
    assert.ok(db.prepare("SELECT 1 FROM history WHERE summary='Received an AI team report' AND via=?").get(`${scope} (${scope} token)`));
  });
}

test('team report: with the page off it is refused, nothing is stored, and reading says it is off', async () => {
  const { send, read, rows, token } = await setup({ on: false });
  for (const hdr of [undefined, await token('full')]) {
    const r = await send(report(), hdr);
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'The AI team page is turned off. Turn it on in Settings, Experimental.');
    assert.equal(rows(), 0);
  }
  const got = await read();
  assert.equal(got.status, 404);
  assert.equal(got.json.code, 'off');
  assert.match(got.json.error, /turned off/);
});

test('team report: nothing sent yet has its own code and sentence', async () => {
  const { read } = await setup();
  const got = await read();
  assert.equal(got.status, 404);
  assert.equal(got.json.code, 'nothing_yet');
  assert.match(got.json.error, /No update from your AI team yet/);
});

test('team report: turning the page off deletes every stored report', async () => {
  const { store, send, read, rows, turn } = await setup();
  const other = store.create({ kind: 'project', data: { name: 'Q' } }).id;
  await send();
  await send(report(), undefined, other);
  assert.equal(rows(), 2);
  await turn(false);
  assert.equal(rows(), 0);
  await turn(true);
  assert.equal((await read()).json.code, 'nothing_yet');
});

test('team report: an unknown project, or a record that is not a project, is 404', async () => {
  const { store, pid, send, read, rows } = await setup();
  const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'F' } }).id;
  for (const id of ['nope', feature]) {
    for (const r of [await send(report(), undefined, id), await read(undefined, id)]) {
      assert.equal(r.status, 404);
      assert.equal(r.json.code, 'no_project');
      assert.match(r.json.error, /project was not found/);
    }
  }
  assert.equal(rows(), 0);
});

test('team report: over 1 MB is 413 in plain words, with or without a declared length', async () => {
  const { send, read, token } = await setup();
  await send();
  const big = JSON.stringify(report({ extra: 'x'.repeat(TEAM_REPORT_MAX_BYTES) }));
  const full = await token('full');
  for (const hdr of [full, { ...full, 'content-length': String(Buffer.byteLength(big)) }]) {
    const r = await send(big, hdr);
    assert.equal(r.status, 413);
    assert.match(r.json.error, /over 1 MB.*not saved.*send it again/);
  }
  assert.deepEqual((await read()).json.report, report());
  // just under the limit is accepted
  assert.equal((await send(report({ extra: 'x'.repeat(TEAM_REPORT_MAX_BYTES - 2000) }))).status, 200);
});

test('team report: a report without a usable generated_at is 400 naming the field, and the earlier one stays', async () => {
  const { send, read } = await setup();
  await send();
  for (const generated_at of [undefined, '', null, 'soon', { at: 1 }]) {
    const r = await send(report({ generated_at, standup: 'must not be saved' }));
    assert.equal(r.status, 400, JSON.stringify(generated_at));
    assert.match(r.json.error, /Add "generated_at"/);
  }
  for (const body of ['not json', '[]', '"text"']) assert.equal((await send(body)).status, 400, body);
  assert.deepEqual((await read()).json.report, report());
});

test('team report: a new report replaces the old one', async () => {
  const { send, read, rows } = await setup();
  await send();
  const next = { generated_at: '2026-02-01T10:00:00Z', roles: [], tasks: [], feed: [], standup: 'New', scorecard: [], needs_you: [] };
  await send(next);
  assert.equal(rows(), 1);
  assert.deepEqual((await read()).json.report, next);
});

test('team report: it is not in an export or a project snapshot, and goes when the project is deleted', async () => {
  const { req, store, pid, send, rows } = await setup();
  const other = store.create({ kind: 'project', data: { name: 'Q' } }).id;
  await send(report({ standup: 'ONLY-IN-THE-REPORT' }));
  await send(report(), undefined, other);
  for (const path of ['/api/export', `/api/export?project=${pid}`, `/api/projects/${pid}/snapshot`]) {
    const r = await req('GET', path);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /ONLY-IN-THE-REPORT|team_report/, path);
  }
  const trashId = store.remove(pid, false);
  assert.equal(rows(), 1); // only the other project's
  assert.doesNotMatch((store.db.prepare('SELECT payload FROM trash WHERE id = ?').get(trashId) as { payload: string }).payload, /ONLY-IN-THE-REPORT/);
});

test('team report: secrets are hidden before they are stored', async () => {
  const { db, send, read } = await setup();
  const leak = `token ${KPT}, key ${SK}, header Authorization: Bearer ${BEARER} and bearer ${BEARER}`;
  const fields = (keys: string[]) => [Object.fromEntries(keys.map((k) => [k, leak]))];
  const r = await send({
    generated_at: '2026-01-31T15:00:00Z', standup: leak,
    roles: fields(['handle', 'name', 'job', 'model', 'now', 'last_result', 'last_at']),
    tasks: fields(['id', 'title', 'status', 'holder', 'bar']),
    feed: fields(['at', 'from', 'text']),
    scorecard: fields(['label', 'value']),
    needs_you: fields(['text', 'at']),
    unknown: leak,
  });
  assert.equal(r.status, 200);
  const got = await read();
  const stored = (db.prepare('SELECT body FROM team_reports').get() as { body: string }).body;
  for (const text of [got.text, stored]) for (const secret of [KPT, SK, BEARER, 'abc123DEF456', 'api03']) assert.ok(!text.includes(secret), secret);
  assert.equal(got.json.report.standup, 'token [hidden], key [hidden], header Authorization: [hidden] and [hidden]');
  assert.equal(got.json.report.feed[0].text, got.json.report.standup);
});

test('validateTeamReport: no part of a bearer token with unusual characters is left, and the text around it stays', () => {
  const r = validateTeamReport(report({ standup: 'sent "Bearer 12|AbC:def%3D!x", then (bearer 0123456789|abcdef:ghij) too' }));
  assert.equal(r.standup, 'sent "[hidden]", then ([hidden]) too');
});

test('validateTeamReport: ordinary words about a bearer stay', () => {
  assert.equal(validateTeamReport(report({ standup: 'The bearer of news.' })).standup, 'The bearer of news.');
});

test('validateTeamReport: only known fields are kept, and wrong shapes become empty', () => {
  const r = validateTeamReport({
    generated_at: '2026-01-31T15:00:00Z', extra: 1,
    roles: [{ handle: 'qa', secret: 'x', now: { deep: true } }, 'not a role', null, ['x']],
    tasks: 'none', standup: ['x'],
    scorecard: [{ label: 'Open', value: 3, ok: 'true' }, { label: 'Done', value: true, ok: true }],
  });
  assert.deepEqual(r, {
    generated_at: '2026-01-31T15:00:00Z',
    roles: [{ handle: 'qa', name: '', job: '', model: '', now: '', last_result: '', last_at: '' }],
    tasks: [], feed: [], standup: '',
    scorecard: [{ label: 'Open', value: '3', ok: false }, { label: 'Done', value: 'true', ok: true }],
    needs_you: [],
  });
  for (const bad of [null, 'x', [], 4]) assert.throws(() => validateTeamReport(bad), TeamReportError);
});

test('validateTeamReport: lists are capped, keeping the first entries', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, handle: i, text: i, label: i }));
  const r = validateTeamReport(report({ roles: many(21), tasks: many(301), feed: many(201), needs_you: many(51), scorecard: many(41) }));
  assert.deepEqual([r.roles.length, r.tasks.length, r.feed.length, r.needs_you.length, r.scorecard.length], [20, 300, 200, 50, 40]);
  assert.equal(r.feed[0].text, '0');
  assert.equal(r.feed.at(-1)!.text, '199');
});

test('validateTeamReport: long text is cut to the limit and says so', () => {
  const r = validateTeamReport(report({ feed: [{ text: 'a'.repeat(4000) }, { text: 'b'.repeat(4001) }], standup: 's'.repeat(20_001), roles: [{ job: 'j'.repeat(5000) }] }));
  assert.equal(r.feed[0].text, 'a'.repeat(4000));
  for (const [text, max] of [[r.feed[1].text, 4000], [r.standup, 20_000], [r.roles[0].job, 4000]] as const) {
    assert.equal(text.length, max);
    assert.ok(text.endsWith('… (shortened)'));
  }
  assert.equal(validateTeamReport(report({ standup: 's'.repeat(20_000) })).standup.length, 20_000);
  // an emoji on the cut is dropped whole, not halved
  const emoji = validateTeamReport(report({ feed: [{ text: 'a'.repeat(3986) + '🍲'.repeat(20) }] })).feed[0].text;
  assert.equal(emoji, 'a'.repeat(3986) + '… (shortened)');
  // a secret that straddles the cut does not survive in part
  const cut = validateTeamReport(report({ feed: [{ text: 'a'.repeat(3975) + ' ' + KPT + 'b'.repeat(100) }] })).feed[0].text;
  assert.doesNotMatch(cut, /kpt_/);
});

test('validateTeamReport: a task status it does not know becomes "other"', () => {
  const statuses = ['ready', 'running', 'blocked', 'done', 'dropped', 'Running', 'waiting', '', undefined];
  const r = validateTeamReport(report({ tasks: statuses.map((status) => ({ status })) }));
  assert.deepEqual(r.tasks.map((t) => t.status), ['ready', 'running', 'blocked', 'done', 'dropped', 'other', 'other', 'other', 'other']);
});
