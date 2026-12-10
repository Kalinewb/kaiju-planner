import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { validateLoopUsage } from '../shared/loopUsage.ts';
import type { UsageDaily } from '../shared/loopUsage.ts';
import { dailyCards } from '../shared/dailySpend.ts';

const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
const zero = [0, 0, 0, 0, 0, 0, 0];
const row = (handle: string, usd: number[] = zero, runs: number[] = zero) => ({ handle, usd, runs });
const good: UsageDaily = { days: DAYS, agents: [row('engineer', [1, 4.1, 0, 0, 3, 2, 2.3], [1, 2, 0, 0, 1, 1, 1]), row('designer')] };
const body = (daily?: unknown) => ({ generated_at: '2026-12-06T12:00:00Z', total_usd: 3, ...(daily === undefined ? {} : { daily }) });

test('team spend: a good daily is kept, and a body without one is unchanged', () => {
  const { daily, ...rest } = validateLoopUsage(body(good));
  assert.deepEqual(daily, good);
  const without = validateLoopUsage(body());
  assert.deepEqual(rest, without);
  assert.ok(!('daily' in without));
});

test('team spend: a daily that cannot be used is left out and the rest is saved', () => {
  const without = validateLoopUsage(body());
  const bad: unknown[] = [
    'x', null, [], { agents: [] }, { days: 'x', agents: [] }, { days: [], agents: [] }, { days: ['today'], agents: [] },
    { days: [20261201], agents: [] }, { days: ['2026-13-01'], agents: [] }, { days: ['2026-02-30'], agents: [] },
    { days: Array(32).fill('2026-12-01'), agents: [] }, { days: DAYS }, { days: DAYS, agents: {} },
  ];
  for (const daily of bad) assert.deepEqual(validateLoopUsage(body(daily)), without, JSON.stringify(daily));
  assert.equal(validateLoopUsage(body({ days: Array(31).fill('2026-12-01'), agents: [] })).daily?.days.length, 31);
});

test('team spend: numbers fit the days, helpers are capped and secrets hidden', () => {
  const agents = [
    { handle: 'sk-ant-abc123DEF456', usd: [1, '2', null, Infinity], runs: [1, 2, 3, 4, 5, 6, 7, 8, 9], extra: 1 },
    { handle: 'qa' },
    ...Array.from({ length: 40 }, () => ({ handle: 'pm' })),
  ];
  const daily = validateLoopUsage(body({ days: DAYS, agents, extra: 1 })).daily!;
  assert.deepEqual(Object.keys(daily), ['days', 'agents']);
  assert.equal(daily.agents.length, 30);
  assert.deepEqual(daily.agents[0], row('[hidden]', [1, 0, 0, 0, 0, 0, 0], [1, 2, 3, 4, 5, 6, 7]));
  assert.deepEqual(daily.agents[1], row('qa'));
});

const ROLES = [{ handle: '@code-review', name: 'Reviewer of changes' }, { handle: '@engineer:kaiju', name: 'Kaiju engineer' }];

test('team spend: cards are ordered by total, and quiet helpers share one line', () => {
  const { cards, quiet } = dailyCards({ days: DAYS, agents: [
    row('lead', [0, 1, 0, 0, 0, 0, 0]), row('designer'), row('engineer', [1, 4.1, 0, 0, 3, 2, 2.3], [1, 2, 0, 0, 0, 0, 0]), row('polish'),
  ] }, null, []);
  assert.deepEqual(cards.map((c) => c.title), ['Engineers', 'Lead']);
  assert.equal(cards[0].total, 'Last 7 days: $12.40');
  assert.equal(cards[0].busiest, 'Busiest: Tuesday, $4.10');
  assert.equal(quiet, 'No spend in the last 7 days: Designer, Polish');
  assert.deepEqual(cards[1].bars, [0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(cards[0].days[1], { date: '2026-12-01', label: 'Tuesday', initial: 'T', amount: '$4.10', runs: '2 runs' });
  assert.deepEqual([cards[0].days[0].runs, cards[0].days[6].label, cards[0].days[6].initial], ['1 run', 'Today', 'Today']);
  assert.doesNotMatch(JSON.stringify(cards), /this week/i);
});

test('team spend: the weekly limit is named only when the loop knows it', () => {
  const daily = { days: DAYS, agents: [row('lead', [12.4, 0, 0, 0, 0, 0, 0])] };
  assert.equal(dailyCards(daily, 0.73, []).cards[0].total, 'Last 7 days: $12.40, about 9% of your weekly limit');
  assert.equal(dailyCards(daily, 0.01, []).cards[0].total, 'Last 7 days: $12.40, less than 1% of your weekly limit');
  assert.doesNotMatch(dailyCards(daily, null, []).cards[0].total, /limit/);
});

test('team spend: names come from the report, then the roster, and never a script name', () => {
  const handles = ['code-review', 'engineer', 'lead', 'other', 'worker', 'review', 'coord', 'plan', 'features', 'audit-qa', 'audit-polish', 'toString'];
  const daily = { days: DAYS, agents: handles.map((h) => row(h, [1, 0, 0, 0, 0, 0, 0])) };
  const titles = dailyCards(daily, null, ROLES).cards.map((c) => c.title);
  assert.deepEqual([...titles].sort(), ['Kaiju engineer', 'Lead', 'Other helpers', 'Reviewer of changes']);
  assert.equal(titles[0], 'Other helpers'); // the nine unknown ones, added together
  const named = (handle: string, roles: typeof ROLES) => dailyCards({ days: DAYS, agents: [row(handle)] }, null, roles).quiet;
  const two = [{ handle: '@engineer:a', name: 'A' }, { handle: '@engineer:b', name: 'B' }];
  assert.equal(named('engineer', two), 'No spend in the last 7 days: Engineers');
  for (const name of ['', ' ', 'worker', '@worker'])
    assert.equal(named('worker', [{ handle: '@worker', name }]), 'No spend in the last 7 days: Other helpers', name);
});

test('team spend: bars stay between 0 and 1, with odd numbers too', () => {
  const daily = { days: DAYS, agents: [row('lead', [-5, 2, 1, 0, 0, 0, 0]), row('qa', [-1, 0, 0, 0, 0, 0, 0])] };
  const { cards, quiet } = dailyCards(daily, null, []);
  assert.deepEqual(cards[0].bars, [0, 1, 0.5, 0, 0, 0, 0]);
  assert.equal(cards[0].total, 'Last 7 days: $3.00');
  assert.equal(quiet, 'No spend in the last 7 days: QA');
  assert.deepEqual(dailyCards({ days: DAYS, agents: [] }, 1, []), { cards: [], quiet: null });
});

for (const TZ of ['America/Los_Angeles', 'Asia/Tokyo']) {
  test(`team spend: 1 December 2026 is a Tuesday in ${TZ}`, () => {
    const code = `import { dailyCards } from './shared/dailySpend.ts';
      console.log(dailyCards({ days: ['2026-12-01'], agents: [{ handle: 'qa', usd: [1], runs: [1] }] }, null, []).cards[0].busiest);`;
    const run = spawnSync(process.execPath, ['--input-type=module-typescript', '-e', code],
      { cwd: new URL('..', import.meta.url), env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(run.stdout.trim(), 'Busiest: Tuesday, $1.00', run.stderr);
  });
}

async function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  let cookie = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: JSON.parse(text) };
  };
  cookie = (await req('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie;
  const path = `/api/projects/${store.create({ kind: 'project', data: { name: 'P' } }).id}/loop-usage`;
  const turn = (b: Record<string, boolean>) => req('POST', '/api/experimental', b);
  const settings = async () => (await req('GET', '/api/experimental')).json;
  const send = async () => assert.equal((await req('POST', path, body(good))).status, 200);
  const usage = async () => (await req('GET', path)).json.usage;
  return { turn, settings, send, usage };
}

test('team spend: day-by-day figures are given out only while the switch is on', async () => {
  const { turn, settings, send, usage } = await setup();
  assert.equal((await turn({ team_page: true })).status, 200);
  assert.equal((await settings()).team_spend, false);
  await send();
  assert.deepEqual(await usage(), validateLoopUsage(body()));
  assert.equal((await turn({ team_spend: true })).status, 200);
  assert.deepEqual((await usage()).daily, good); // kept while it was off
  assert.equal((await turn({ team_spend: false })).status, 200);
  assert.ok(!('daily' in await usage()));
});

test('team spend: it needs the AI team page, and turning that off turns it off', async () => {
  const { turn, settings } = await setup();
  for (const b of [{ team_spend: true }, { team_spend: true, chat: true }] as Record<string, boolean>[]) {
    const r = await turn(b);
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'Turn on the AI team page first, then this.');
  }
  assert.deepEqual([(await settings()).team_spend, (await settings()).chat], [false, false]);
  assert.equal((await turn({ team_page: true, team_spend: true })).status, 200);
  assert.equal((await turn({ team_page: false, team_spend: true })).status, 409);
  assert.equal((await settings()).team_spend, true);
  assert.equal((await turn({ team_page: false })).status, 200);
  assert.equal((await settings()).team_spend, false);
});
