import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { validateLoopUsage, LOOP_USAGE_MAX_BYTES } from '../shared/loopUsage.ts';
import { paceLine, runway, trendWords, usageStale } from '../shared/usageSummary.ts';
import { ApiError } from '../web/src/api.ts';
import { assertBefore } from './text-order.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/team.tsx';
const { Usage, TeamReportView, loadUsage } = await import(page);

const KPT = 'kpt_abc123DEF456ghi789JKL012mno';
const fiveHour = { pct: 15, resets_at: '2026-02-01T00:40:00+01:00', pace_pct_per_hour: null, full_at: null, full_before_reset: false, collecting_hours: 0.2 };
const week = { pct: 60, resets_at: '2026-02-05T15:00:00+01:00', pace_pct_per_hour: 1.5, full_at: '2026-02-02T14:00:00+01:00', full_before_reset: true, collecting_hours: 0 };
const agent = { agent: 'worker', model: 'sonnet', runs: 129, total_usd: 68.37, avg_usd: 0.53, share_pct: 40.9, trend_pct: 12, week_pct_per_run: null };
const usage = (more: Record<string, unknown> = {}) => ({
  generated_at: '2026-01-31T15:00:00+01:00', hours: 24, total_usd: 167.11, usd_per_hour: 6.96, prev_total_usd: null,
  hourly_usd: [0.71, 0, 24.02], by_loop: [{ loop: 'kaiju', usd: 74.89 }], runs: 257, runs_without_spend: 56, runs_with_error: 0,
  agents: [agent],
  plan: { sample_at: '2026-01-31T14:38:00+01:00', samples: 3, week_pct_per_usd: null, five_hour: fiveHour, seven_day: week },
  pace: { name: 'steady', mode: 'auto', hours: '0-24', week_reserve_pct: 20, session_reserve_pct: 25, hour_pct: 0, day_pct: 0, hourly_usd: 20, waiting: true, reason: 'ahead of the weekly pace', allowed_now: { seven_day: 50 } },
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
  const send = (body: unknown = usage(), hdr?: Record<string, string>, id = pid) => req('POST', `/api/projects/${id}/loop-usage`, body, hdr);
  const read = (hdr?: Record<string, string>, id = pid) => req('GET', `/api/projects/${id}/loop-usage`, undefined, hdr);
  const token = async (scope: string) => ({ authorization: `Bearer ${(await req('POST', '/api/tokens', { name: scope, scope })).json.token}` });
  const count = (table: 'loop_usage' | 'history') => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { db, store, req, pid, turn, send, read, token, count };
}

test('loop usage: needs a login', async () => {
  const { send, read, count } = await setup();
  assert.equal((await send(usage(), {})).status, 401);
  assert.equal((await read({})).status, 401);
  assert.equal(count('loop_usage'), 0);
});

test('loop usage: the owner can send it and read it back, and a new one replaces it', async () => {
  const { send, read, count } = await setup();
  const sent = await send();
  assert.equal(sent.status, 200);
  assert.deepEqual((await read()).json, { received_at: sent.json.received_at, usage: usage() });
  await send(usage({ total_usd: 1 }));
  assert.equal((await read()).json.usage.total_usd, 1);
  assert.equal(count('loop_usage'), 1);
});

for (const scope of ['drafts', 'manager']) {
  test(`loop usage: a ${scope} token cannot send it, and can read it`, async () => {
    const { send, read, token, count } = await setup();
    const hdr = await token(scope);
    const r = await send(usage(), hdr);
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.equal(count('loop_usage'), 0);
    await send();
    assert.equal((await read(hdr)).status, 200);
  });
}

for (const scope of ['admin', 'full']) {
  test(`loop usage: the ${scope} power level can send and read, with no history line`, async () => {
    const { send, read, token, count } = await setup();
    const hdr = await token(scope);
    const before = count('history');
    for (let i = 0; i < 3; i++) assert.equal((await send(usage(), hdr)).status, 200);
    assert.equal((await read(hdr)).status, 200);
    assert.equal(count('history'), before);
  });
}

test('loop usage: off and nothing yet have their own codes, and turning the page off deletes it', async () => {
  const { send, read, turn, count } = await setup({ on: false });
  for (const r of [await send(), await read()]) {
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'off');
    assert.equal(r.json.error, 'The AI team page is turned off. Turn it on in Settings, Experimental.');
  }
  assert.equal(count('loop_usage'), 0);
  await turn(true);
  const none = await read();
  assert.equal(none.status, 404);
  assert.equal(none.json.code, 'nothing_yet');
  await send();
  await turn(false);
  assert.equal(count('loop_usage'), 0);
});

test('loop usage: an unknown project is 404', async () => {
  const { send, read } = await setup();
  for (const r of [await send(usage(), undefined, 'nope'), await read(undefined, 'nope')]) {
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'no_project');
  }
});

test('loop usage: a body that cannot be used is 400, and the earlier one stays', async () => {
  const { send, read } = await setup();
  await send();
  for (const body of ['not json', '[]', '"text"', 'null', usage({ generated_at: undefined }), usage({ generated_at: 'soon' }), usage({ generated_at: 5 })]) {
    const r = await send(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, /JSON object|generated_at/);
  }
  assert.deepEqual((await read()).json.usage, usage());
});

test('loop usage: over 256 KB is 413 in plain words, with or without a declared length', async () => {
  const { send, token, count } = await setup();
  const big = JSON.stringify(usage({ extra: 'x'.repeat(LOOP_USAGE_MAX_BYTES) }));
  const full = await token('full');
  for (const hdr of [full, { ...full, 'content-length': String(Buffer.byteLength(big)) }]) {
    const r = await send(big, hdr);
    assert.equal(r.status, 413);
    assert.match(r.json.error, /over 256 KB.*not saved/);
  }
  assert.equal(count('loop_usage'), 0);
  assert.equal((await send(usage({ extra: 'x'.repeat(LOOP_USAGE_MAX_BYTES - 3000) }))).status, 200);
});

test('loop usage: secrets are hidden and unknown fields dropped before it is stored', async () => {
  const { db, send, read } = await setup();
  const leak = `token ${KPT}`;
  const sent = await send(usage({
    unknown: leak,
    by_loop: [{ loop: leak, usd: 1, extra: leak }], agents: [{ ...agent, agent: leak, model: leak, extra: leak }],
    pace: { ...usage().pace, name: leak, mode: leak, hours: leak, reason: leak, limits: { why: leak }, allowed_now: { other: leak } },
    plan: { sample_at: leak, five_hour: { ...fiveHour, resets_at: leak, extra: leak } },
  }));
  assert.equal(sent.status, 200);
  const stored = (db.prepare('SELECT body FROM loop_usage').get() as { body: string }).body;
  for (const text of [stored, (await read()).text]) {
    assert.ok(!text.includes('abc123DEF456'));
    assert.doesNotMatch(text, /extra|unknown|limits/);
  }
  const got = (await read()).json.usage;
  assert.equal(got.pace.reason, 'token [hidden]');
  assert.equal(got.agents[0].agent, 'token [hidden]');
  assert.equal(got.plan.sample_at, null);
  assert.deepEqual(got.pace.allowed_now, {});
});

test('loop usage: it is not in an export or a project snapshot, and goes when the project is deleted', async () => {
  const { req, store, pid, send, count } = await setup();
  await send(usage({ pace: { reason: 'ONLY-IN-THE-USAGE' } }));
  for (const path of ['/api/export', `/api/export?project=${pid}`, `/api/projects/${pid}/snapshot`]) {
    const r = await req('GET', path);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /ONLY-IN-THE-USAGE|loop_usage/, path);
  }
  const trashId = store.remove(pid, false);
  assert.equal(count('loop_usage'), 0);
  assert.doesNotMatch((store.db.prepare('SELECT payload FROM trash WHERE id = ?').get(trashId) as { payload: string }).payload, /ONLY-IN-THE-USAGE/);
});

test('validateLoopUsage: wrong shapes become empty, lists are capped and the newest hours kept', () => {
  const many = (n: number) => Array.from({ length: n }, () => ({}));
  const r = validateLoopUsage({
    generated_at: '2026-11-30T20:52:35+0100', total_usd: '5', usd_per_hour: Infinity,
    hourly_usd: [...Array.from({ length: 200 }, (_, i) => i), 'x'], by_loop: many(21), agents: many(51), plan: 'x', pace: null,
  });
  assert.equal(r.generated_at, '2026-11-30T20:52:35+01:00');
  assert.deepEqual([r.total_usd, r.usd_per_hour, r.runs], [null, null, null]);
  assert.deepEqual([r.hourly_usd.length, r.hourly_usd[0], r.hourly_usd.at(-2), r.hourly_usd.at(-1)], [168, 33, 199, 0]);
  assert.deepEqual([r.by_loop.length, r.agents.length], [20, 50]);
  assert.deepEqual(r.plan, { sample_at: null, samples: null, week_pct_per_usd: null });
  assert.equal(r.pace.waiting, false);
});

const now = Date.parse('2026-01-31T15:00:00Z');

test('usage words: how long each limit lasts', () => {
  assert.deepEqual(runway(fiveHour, '5-hour limit', now), { text: 'Measuring the pace: about 12 minutes more', warn: false });
  assert.equal(runway({ ...fiveHour, collecting_hours: 2 }, '5-hour limit', now).text, 'Measuring the pace: about 2 hours more');
  const full = runway(week, 'weekly limit', now);
  assert.equal(full.warn, true);
  assert.match(full.text, /^At this pace the weekly limit is reached .*\d.*, before it resets$/);
  assert.deepEqual(runway({ ...week, full_before_reset: false }, 'weekly limit', now), { text: 'Lasts until it resets', warn: false });
  assert.deepEqual(runway({ ...week, pct: 100 }, 'weekly limit', now), { text: 'The weekly limit is used up.', warn: true });
  assert.match(runway({ ...week, resets_at: '2026-01-30T00:00:00Z' }, 'weekly limit', now).text, /has reset since/);
});

test('usage words: pace, trend and age', () => {
  assert.equal(paceLine(validateLoopUsage(usage()).pace), 'Loops are waiting: ahead of the weekly pace');
  assert.equal(paceLine(validateLoopUsage(usage({ pace: {} })).pace), 'Loops are working');
  assert.deepEqual([12, -5, 0, null].map((n) => trendWords(n)), [
    { arrow: '↑', text: 'Up 12%' }, { arrow: '↓', text: 'Down 5%' }, { arrow: '', text: 'No change' }, { arrow: '', text: 'Not known yet' },
  ]);
  assert.equal(usageStale('2026-01-31T14:30:00Z', now), null);
  assert.equal(usageStale('2026-01-31T14:15:00Z', now), 'These figures are 45 minutes old. Your build loop may be paused.');
});

const render = (view: object | null, error: string | null = null) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Usage, { view, error, onRetry: () => {}, now })));
const shown = (more: Record<string, unknown> = {}, received_at = '2026-01-31T14:55:00Z') => render({ state: 'usage', received_at, usage: validateLoopUsage(usage(more)) });

test('usage section: limits, pace, spend and agents, with nothing to change', () => {
  const html = shown();
  for (const s of ['5-hour limit', 'Weekly limit', '15% used', '60% used', 'Resets ', 'before it resets', 'your own use counts', 'Pace: steady',
    'Loops are waiting: ahead of the weekly pace', 'Total: $167.11. Per hour: $6.96.', 'estimates at API prices', '$74.89', 'Up 12%', '$0.53', '41%'])
    assert.ok(html.includes(s), s);
  assert.match(html, /role="img" aria-label="Estimated spend in each hour\. Highest \$24\.02, newest \$24\.02\."/);
  // cards below 640 px, a table from there up
  assert.match(html, /<ul class="[^"]*sm:hidden/);
  assert.match(html, /class="hidden overflow-x-auto sm:block"><table/);
  assert.ok(!html.includes('Weekly limit per run'));
  assert.ok(shown({ agents: [{ ...agent, week_pct_per_run: 0.4 }] }).includes('Weekly limit per run'));
  assert.doesNotMatch(html, /<(a|input|select|textarea|form)\b/);
  assert.ok(!html.includes('may be paused'));
  assert.match(shown({}, '2026-01-31T13:00:00Z'), /role="status"[^>]*>These figures are 2 hours old/);
});

test('usage section: loading, empty, error and off', () => {
  assert.ok(render(null).includes('Loading…'));
  assert.ok(render({ state: 'nothing_yet' }).includes('No usage figures yet.'));
  assert.match(render(null, 'No connection'), /role="alert"[\s\S]*No connection[\s\S]*Try again/);
  assert.equal(render({ state: 'off' }), '');
  const empty = render({ state: 'usage', received_at: '2026-01-31T14:55:00Z', usage: validateLoopUsage({ generated_at: '2026-01-31T14:55:00Z' }) });
  for (const s of ['Claude has not reported this limit yet.', 'No agent runs in this period.', 'Total: Not known.']) assert.ok(empty.includes(s), s);
});

test('usage section: it sits under the questions of the report', () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TeamReportView, {
    received_at: '2026-01-31T14:55:00Z', now, usage: 'USAGE-HERE',
    report: { generated_at: '2026-01-31T14:55:00Z', roles: [], tasks: [], feed: [], standup: '', scorecard: [], needs_you: [] },
  })));
  assertBefore(html, 'Questions from your AI team', 'USAGE-HERE');
  assertBefore(html, 'USAGE-HERE', 'No helpers');
});

test('usage section: "off" and "nothing yet" are answers, other failures stay failures', async () => {
  const fail = (body: object) => () => Promise.reject(new ApiError(404, body));
  assert.deepEqual(await loadUsage(fail({ error: 'x', code: 'off' })), { state: 'off' });
  assert.deepEqual(await loadUsage(fail({ error: 'x', code: 'nothing_yet' })), { state: 'nothing_yet' });
  await assert.rejects(loadUsage(fail({ error: 'Gone' })), /Gone/);
});
