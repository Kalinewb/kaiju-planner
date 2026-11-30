import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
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
const { TeamReportView, TeamOff, TeamNothingYet, loadTeam } = await import(page);

const now = Date.parse('2026-01-31T15:00:00Z');
const at = '2026-01-31T14:54:00Z';
const render = (component: FunctionComponent<any>, props: object = {}) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(component, props)));
const view = (raw: Record<string, unknown>, received_at = at) => render(TeamReportView, { received_at, report: validateTeamReport({ generated_at: at, ...raw }), now });
const full = {
  roles: [{ name: 'Release', job: 'Ships it.', model: 'Sonnet', now: 'Deploying', last_result: 'Shipped', last_at: at }],
  tasks: [{ id: 'ID-77', title: 'Add search', status: 'running', holder: 'Engineer' }, { title: 'Old one', status: 'done' }],
  feed: [{ at, from: 'Lead', text: 'Line one\nLine two' }],
  standup: 'Yesterday: login.',
  scorecard: [{ label: 'Tests', value: 'all passing', ok: true }, { label: 'Build', value: 'failing', ok: false }],
  needs_you: [{ text: 'Include comments?', at }],
};

test('team page: the sections come in order', () => {
  const html = view(full);
  const order = ['Last update 6 minutes ago · 1 being built · 0 waiting · 1 needs you', 'Questions from your AI team', '>Team<', '>Tasks (2)<', 'Latest messages', 'standup', '>Health<'];
  const found = order.map((s) => html.indexOf(s));
  assert.ok(found.every((p, i) => p >= 0 && (i === 0 || p > found[i - 1])), String(found));
});

test('team page: every section folds with a finger-sized heading, and Done and the standup start folded', () => {
  const html = view(full);
  const summaries = html.match(/<summary [^>]*>/g)!;
  assert.equal(summaries.length, 8);
  for (const s of summaries) assert.match(s, /\bmin-h-11\b/);
  assert.match(html, /<details class="[^"]*"><summary [^>]*><h3 [^>]*>Done \(1\)/);
  assert.match(html, /<details class="[^"]*"><summary [^>]*><h2 [^>]*>Today&#x27;s standup/);
  assert.match(html, /<details open="" class="[^"]*"><summary [^>]*><h3 [^>]*>Being built \(1\)/);
});

test('team page: it can change nothing, and task ids stay off the screen', () => {
  const html = view(full);
  assert.doesNotMatch(html, /<(a|input|select|textarea|form)\b/);
  for (const button of html.match(/<button [^>]*>/g)!) assert.match(button, /type="button"/);
  assert.ok(!html.includes('ID-77'));
});

test('team page: loop text stays plain text with its line breaks', () => {
  const html = view({ feed: [{ at, from: 'Lead', text: '<img src=x onerror=alert(1)> [a](http://x) **b**\nnext' }] });
  assert.ok(!html.includes('<img'));
  assert.match(html, /<span class="whitespace-pre-wrap [^"]*">&lt;img src=x onerror=alert\(1\)&gt; \[a\]\(http:\/\/x\) \*\*b\*\*\nnext<\/span>/);
  assert.doesNotMatch(readFileSync(new URL(page, import.meta.url), 'utf8'), /dangerouslySetInnerHTML|<Markdown/);
});

test('team page: times are relative, with the exact time in a title on a finger-sized button', () => {
  const html = view(full);
  assert.match(html, /<button type="button" title="[^"]*2026[^"]*" aria-expanded="false" class="[^"]*\bmin-h-11\b[^"]*"><time dateTime="2026-01-31T14:54:00Z"[^>]*>6 minutes ago<\/time>/);
  assert.match(view({ feed: [{ at: 'yesterday', text: 'x' }] }), />yesterday<\/span>/);
});

test('team page: health says in words whether each line is fine', () => {
  const html = view(full);
  assert.match(html, /aria-hidden="true" class="[^"]*bg-ok"[\s\S]*Tests: all passing[\s\S]*>Fine</);
  assert.match(html, /aria-hidden="true" class="[^"]*bg-warn"[\s\S]*Build: failing[\s\S]*>Needs attention</);
});

test('team page: messages come 30 at a time, newest first, with "Show older"', () => {
  const feed = Array.from({ length: 35 }, (_, i) => ({ at: new Date(now - i * 60_000).toISOString(), from: 'Lead', text: `message ${i};` })).reverse();
  const html = view({ feed });
  assert.equal(html.match(/id="team-message-/g)!.length, 30);
  assert.ok(html.indexOf('message 0;') < html.indexOf('message 29;'));
  assert.ok(!html.includes('message 30;'));
  assert.match(html, /<button type="button" class="[^"]*min-h-11[^"]*">Show older \(5 more\)</);
  assert.ok(!view(full).includes('Show older'));
});

test('team page: an old update says the team may be paused, and a fresh one does not', () => {
  assert.match(view(full, '2026-01-31T11:00:00Z'), /role="status"[^>]*>Your AI team has not sent an update for 4 hours\. It may be paused\./);
  assert.ok(!view(full).includes('may be paused'));
});

test('team page: an almost empty report says what is missing', () => {
  const html = view({});
  for (const s of ['No questions right now.', 'No helpers', 'No tasks', 'No messages', 'No standup', 'No health checks']) assert.ok(html.includes(s), s);
});

test('team page: switched off, it points to Settings', () => {
  assert.match(render(TeamOff), /turned off\..*Settings.*<a [^>]*min-h-11[^>]*href="\/settings"/);
});

test('team page: before the first update it says so and names the tool that sends one', () => {
  const html = render(TeamNothingYet);
  assert.ok(html.includes('No update from your AI team yet. When your build loop sends one, it appears here.'));
  assert.ok(html.includes('kaiju_send_team_report'));
});

test('team page: "off" and "nothing yet" are answers, other failures stay failures', async () => {
  const fail = (status: number, body: object) => () => Promise.reject(new ApiError(status, body));
  assert.deepEqual(await loadTeam(fail(404, { error: 'x', code: 'off' })), { state: 'off' });
  assert.deepEqual(await loadTeam(fail(404, { error: 'x', code: 'nothing_yet' })), { state: 'nothing_yet' });
  await assert.rejects(loadTeam(fail(404, { error: 'Gone', code: 'no_project' })), /Gone/);
  await assert.rejects(loadTeam(fail(0, { error: 'No connection' })), /No connection/);
  const report = validateTeamReport({ generated_at: at });
  assert.deepEqual(await loadTeam(async () => ({ received_at: at, report })), { state: 'report', received_at: at, report });
});

test('team page: the route sits in the project, and its link follows Needs you only when the setting is on', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /<Route path="team" element=\{<TeamPage \/>\} \/>/);
  const lines = app.split('\n');
  const needs = lines.findIndex((l) => l.includes('/needs`} className={linkCls}'));
  assert.match(lines[needs + 1], /\{experimental\.data\?\.team_page && <NavLink to=\{`\/p\/\$\{pid\}\/team`\} className=\{linkCls\}>AI team<\/NavLink>\}/);
});
