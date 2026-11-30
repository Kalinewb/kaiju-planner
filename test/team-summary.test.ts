import test from 'node:test';
import assert from 'node:assert/strict';
import { newestFirst, staleSentence, statusWord, taskGroups, teamRoles, timeAgo, topLine } from '../shared/teamSummary.ts';
import { validateTeamReport } from '../shared/teamReport.ts';

const now = Date.parse('2026-01-31T15:00:00Z');
const before = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const report = (raw: Record<string, unknown>) => validateTeamReport({ generated_at: before(0), ...raw });
const tasks = (...statuses: string[]) => report({ tasks: statuses.map((status, i) => ({ id: `T-${i}`, title: `Task ${i}`, status })) }).tasks;

test('team summary: each status has plain words', () => {
  assert.deepEqual(['running', 'ready', 'blocked', 'done', 'dropped'].map(statusWord), ['Being built', 'Waiting', 'Stuck', 'Done', 'Dropped']);
});

test('team summary: an unknown status is shown as "Other"', () => {
  for (const status of ['other', 'review', '', 'constructor', 'toString', 'Running']) assert.equal(statusWord(status), 'Other', status);
  assert.deepEqual(taskGroups(tasks('paused')).map((g) => g.word), ['Other']);
});

test('team summary: tasks are grouped in one order, with Done and Dropped folded and empty groups left out', () => {
  const groups = taskGroups(tasks('dropped', 'done', 'ready', 'running', 'done', 'blocked', 'mystery'));
  assert.deepEqual(groups.map((g) => [g.word, g.tasks.length, g.folded]), [
    ['Being built', 1, false], ['Waiting', 1, false], ['Stuck', 1, false], ['Done', 2, true], ['Dropped', 1, true], ['Other', 1, false]]);
  assert.deepEqual(taskGroups([]), []);
});

test('team summary: the top line counts what is being built, waiting and needing you', () => {
  const r = report({ tasks: [...Array(2).fill({ status: 'running' }), ...Array(9).fill({ status: 'ready' }), { status: 'done' }, { status: 'blocked' }], needs_you: [{ text: 'Which one?' }] });
  assert.equal(topLine(before(6), r, now), 'Last update 6 minutes ago · 2 being built · 9 waiting · 1 needs you');
  assert.equal(topLine(before(1), report({ needs_you: [{ text: 'a' }, { text: 'b' }] }), now), 'Last update 1 minute ago · 0 being built · 0 waiting · 2 need you');
  assert.equal(topLine(before(0), report({}), now), 'Last update just now · 0 being built · 0 waiting · 0 need you');
});

test('team summary: a device clock that is behind still reads "just now" in the top line', () => {
  assert.match(topLine(before(-90), report({}), now), /^Last update just now ·/);
});

test('team summary: ages are said in minutes, hours and days', () => {
  assert.deepEqual([0.5, 59, 60, 179, 47 * 60, 48 * 60].map((m) => timeAgo(before(m), now)),
    ['just now', '59 minutes ago', '1 hour ago', '2 hours ago', '47 hours ago', '2 days ago']);
  assert.equal(timeAgo(before(-2), now), 'just now');
});

test('team summary: a text that is not a past time gets no age', () => {
  for (const at of ['', 'yesterday', 'Sprint 3', '7', before(-60)]) assert.equal(timeAgo(at, now), '', at);
});

test('team summary: no staleness sentence at 1 hour 59 minutes, or at exactly 2 hours', () => {
  assert.equal(staleSentence(before(119), now), null);
  assert.equal(staleSentence(before(120), now), null);
  assert.equal(staleSentence('', now), null);
});

test('team summary: after 2 hours it calmly says the team may be paused', () => {
  assert.equal(staleSentence(before(121), now), 'Your AI team has not sent an update for 2 hours. It may be paused.');
  assert.equal(staleSentence(before(185), now), 'Your AI team has not sent an update for 3 hours. It may be paused.');
});

test('team summary: roles stay in the order the report gives, whatever their names', () => {
  const roles = teamRoles(report({ roles: [{ handle: 'release', name: 'Release' }, { handle: 'qa', name: '' }, { name: 'Lead' }, {}] }).roles);
  assert.deepEqual(roles.map((r) => r.title), ['Release', 'qa', 'Lead', 'Unnamed helper']);
});

test('team summary: messages are newest first, and ones without a time go last in report order', () => {
  const feed = report({ feed: [{ text: 'no time A' }, { at: before(60), text: 'older' }, { at: 'soon', text: 'no time B' }, { at: before(1), text: 'newest' }] }).feed;
  assert.deepEqual(newestFirst(feed).map((m) => m.text), ['newest', 'older', 'no time A', 'no time B']);
  assert.equal(feed[0].text, 'no time A', 'the report itself is not reordered');
});
