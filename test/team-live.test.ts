import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { liveCards, validateTeamActivity } from '../shared/teamActivity.ts';
import { validateTeamReport } from '../shared/teamReport.ts';
import { ApiError } from '../web/src/api.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/team.tsx';
const { TeamReportView, loadActivity } = await import(page);

const received = '2026-01-31T15:00:00Z';
const now = Date.parse(received);
const MIN = 60_000;
const role = (handle: string, extra: object = {}) => ({ handle, name: '', job: '', model: '', now: `report ${handle}`, last_result: '', last_at: '', ...extra });
const roles = [
  role('@pm'),
  role('@lead', { last_result: 'old merge', last_at: '2026-01-31T10:00:00Z' }),
  role('@qa', { last_result: 'newer report', last_at: '2026-01-31T14:59:00Z' }),
  role('@engineer:kaiju'),
];
const activity = validateTeamActivity({ generated_at: received, helpers: [
  { handle: 'lead', state: 'working', doing: 'Reviewing', since: '2026-01-31T14:56:00Z', last: 'new merge', last_at: '2026-01-31T14:00:00Z' },
  { handle: 'QA', state: 'idle', last: 'older live', last_at: '2026-01-31T13:00:00Z' },
  { handle: 'engineer:kaiju', state: 'working', doing: 'Lane 1: Building: A\nLane 2: Building: B', since: '2026-01-31T14:50:00Z' },
  { handle: 'tester', state: 'working', doing: 'Testing', since: received },
] });
const titled = (cards: { title: string }[]) => cards.map((c) => c.title);

test('live cards: handles match, working cards come first in report order, and the newer result wins', () => {
  const { cards, sentence } = liveCards(roles, activity, received, now);
  assert.equal(sentence, null);
  assert.deepEqual(titled(cards), ['@lead', '@engineer:kaiju', 'tester', '@pm', '@qa']);
  const [lead, , tester, pm, qa] = cards;
  assert.deepEqual([lead.state, lead.doing, lead.duration, lead.last], ['working', 'Reviewing', 'for 4 minutes', 'new merge']);
  assert.deepEqual([tester.state, tester.doing, tester.duration], ['working', 'Testing', '']);
  assert.deepEqual([pm.state, pm.doing], ['idle', 'report @pm']);
  assert.deepEqual([qa.doing, qa.last, qa.last_at], ['report @qa', 'newer report', '2026-01-31T14:59:00Z']);
});

test('live cards: no sentence at 9 min 59 s; at 10 min 1 s everyone is idle and the report speaks', () => {
  assert.equal(liveCards(roles, activity, received, now + 10 * MIN - 1000).sentence, null);
  const { cards, sentence } = liveCards(roles, activity, received, now + 10 * MIN + 1000);
  assert.equal(sentence, 'Last heard from your AI team 10 minutes ago. It may be paused.');
  assert.ok(cards.every((c) => c.state === 'idle' && c.duration === ''));
  assert.deepEqual(titled(cards), ['@pm', '@lead', '@qa', '@engineer:kaiju', 'tester']);
  assert.equal(cards[1].doing, 'report @lead');
  assert.equal(cards[4].doing, '');
});

test('live cards: a device clock that is behind keeps the activity fresh', () => {
  const { cards, sentence } = liveCards(roles, activity, received, now - 30 * MIN);
  assert.equal(sentence, null);
  assert.equal(cards[0].duration, 'for 4 minutes');
});

const report = validateTeamReport({ generated_at: received, roles: [{ handle: '@lead', name: 'Lead', now: 'Planning', last_result: 'Shipped', last_at: received }] });
const view = (props: object, at = now) => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(TeamReportView, { received_at: received, report, now: at, ...props })));
const team = (html: string) => html.slice(html.indexOf('>Team</h2>'), html.indexOf('>Tasks ('));
const live = { received_at: received, activity };

test('team cards: state words with a hidden icon, one line per lane, and finger-sized times', () => {
  const html = team(view({ activity: live }, now + MIN));
  assert.match(html, /<span aria-hidden="true">▶ <\/span>Working<\/div>/);
  assert.equal(html.match(/<\/span>Idle<\/div>/g)!.length, 1);
  assert.match(html, /whitespace-pre-wrap[^>]*>Lane 1: Building: A\nLane 2: Building: B\nLongest for 11 minutes</);
  assert.match(html, />Reviewing · for 5 minutes</);
  assert.match(html, /<button [^>]*min-h-11/);
  assert.ok(!html.includes('may be paused'));
});

test('team cards: when the activity is old there is one sentence, not two', () => {
  const html = view({ activity: live }, now + 3 * 60 * MIN);
  assert.equal(html.match(/may be paused/g)!.length, 1);
  assert.ok(html.indexOf('Last heard from your AI team 3 hours ago.') > html.indexOf('>Team</h2>'));
  assert.match(html, /<span aria-hidden="true">○ <\/span>Idle<\/div>/);
  assert.match(html, />Planning<\/span><span [^>]*>From the update 3 hours ago</);
  assert.ok(!html.includes('>Working'));
});

test('team cards: without live activity the markup is the same as before', () => {
  const html = team(view({ activity: null }));
  assert.ok(html.includes('<li class="min-w-0 space-y-2 rounded-lg border border-line p-3"><div><h3 class="font-semibold"><span class="whitespace-pre-wrap [overflow-wrap:anywhere]">Lead</span></h3></div><div><div class="text-xs font-semibold text-muted">Doing now</div><span class="whitespace-pre-wrap [overflow-wrap:anywhere] block">Planning</span></div><div><div class="text-xs font-semibold text-muted">Last result</div>'), html);
  assert.doesNotMatch(html, /Working|Idle|Try again|role="status"/);
  assert.equal(view({ activity: null }), view({}));
});

test('team cards: a failed load keeps the page and offers Try again under Team', () => {
  const html = view({ activityError: 'No connection.', onActivityRetry: () => {} });
  assert.ok(html.indexOf('Try again') > html.indexOf('>Team</h2>'));
  assert.ok(html.indexOf('Try again') < html.indexOf('>Tasks ('));
  assert.ok(html.includes('Planning'));
});

test('team activity: "off" and "nothing yet" mean no live data, other failures stay failures', async () => {
  const fail = (status: number, code?: string) => () => Promise.reject(new ApiError(status, { error: 'x', code }));
  assert.equal(await loadActivity(fail(404, 'off')), null);
  assert.equal(await loadActivity(fail(404, 'nothing_yet')), null);
  await assert.rejects(loadActivity(fail(404, 'no_project')));
  await assert.rejects(loadActivity(fail(500)));
  assert.deepEqual(await loadActivity(async () => live), live);
});
