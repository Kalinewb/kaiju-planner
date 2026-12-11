import test from 'node:test';
import assert from 'node:assert/strict';
import { awayHistory, awayLines, awaySummary, byHelper } from '../web/src/away.ts';
import type { HistoryItem } from '../web/src/api.ts';
import { TEAM_REPORT_HISTORY } from '../shared/teamReport.ts';

const SEEN = '2026-12-01T10:00:00.000Z';
const LATER = '2026-12-02T10:00:00.000Z';
let ids = 0;
const line = (o: Partial<HistoryItem> = {}): HistoryItem => ({ id: `h-${++ids}`, project_id: 'p1', entity_id: `e-${ids}`, kind: 'task', action: 'completed', summary: 'Task "x": Open → Completed', actor: 'Claude Code', via: null, at: LATER, ...o });
const P = [{ id: 'p1', name: 'Planner', waiting: 2 }];
const summary = (items: HistoryItem[], projects = P) => awaySummary(items, SEEN, projects);
const phrases = (items: HistoryItem[]) => summary(items).projects[0].phrases;

test('away: only entries newer than what was seen count', () => {
  const s = summary([line({ at: SEEN }), line({ at: '2026-11-30T10:00:00.000Z' }), line()]);
  assert.deepEqual(s.projects, [{ pid: 'p1', name: 'Planner', phrases: ['finished 1 task'], waiting: 2 }]);
  assert.equal(s.newestAt, LATER);
  assert.equal(s.anything, true);
  assert.equal(summary([line({ at: SEEN })]).anything, false);
});

test('away: your own lines, accepted suggestions and AI team reports never count', () => {
  const items = [
    line({ actor: 'You' }),
    line({ actor: 'Claude (suggestion you accepted)' }),
    line({ project_id: null as unknown as string, action: 'token', summary: TEAM_REPORT_HISTORY, via: 'loop (admin token)' }),
  ];
  const s = summary(items);
  assert.equal(s.anything, false);
  assert.deepEqual(awayLines(s), { projects: [], more: undefined, trashed: undefined, outside: undefined });
});

test('away: a change made with an access token always counts', () => {
  assert.equal(byHelper(line({ actor: 'You', via: 'loop (full token)' })), true);
  assert.equal(byHelper(line({ actor: 'Claude (suggestion)' })), true);
  assert.deepEqual(phrases([line({ actor: 'You', via: 'loop (full token)' })]), ['finished 1 task']);
});

test('away: phrases come in a fixed order, with the right plurals', () => {
  assert.deepEqual(phrases([line(), line(), line()]), ['finished 3 tasks']);
  assert.deepEqual(phrases([
    line({ action: 'created', kind: 'feature' }), line({ action: 'created', kind: 'issue' }), line({ action: 'created', kind: 'issue' }), line(),
  ]), ['finished 1 task', 'reported 2 issues', 'added 1 feature']);
  assert.deepEqual(phrases([line({ action: 'commented', kind: 'feature' }), line({ action: 'commented' }), line({ action: 'edited', kind: 'qa' }), line({ action: 'status', kind: 'part' })]),
    ['changed the status of 1 component', 'edited 1 test checklist', 'left 2 comments']);
  assert.deepEqual(phrases([line({ action: 'link', kind: 'link' }), line({ action: 'imported', kind: 'project' }), line({ action: 'comment removed', kind: null as unknown as string })]),
    ['made 3 other changes']);
});

test('away: restored comments and relationships are named for what they are', () => {
  assert.deepEqual(phrases([line({ action: 'restored', kind: 'feature', summary: 'Restored a comment by You on feature "x" from the trash' }), line({ action: 'restored', kind: 'link', summary: 'Restored the relationship x from the trash' })]),
    ['restored 1 comment from the trash', 'restored 1 relationship from the trash']);
});

test('away: a long line ends with "and more", but approvals and the trash are never cut', () => {
  const four = [line(), line({ action: 'created', kind: 'feature' }), line({ action: 'status' }), line({ action: 'edited' })];
  assert.equal(phrases(four).length, 4);
  assert.deepEqual(phrases([...four, line({ action: 'commented' }), line({ action: 'link', kind: 'link' })]),
    ['finished 1 task', 'added 1 feature', 'changed the status of 1 task', 'edited 1 task', 'and more']);
  const all = [...four, line({ action: 'approved', kind: 'feature' }), line({ action: 'deleted' }), line({ action: 'restored' })];
  assert.deepEqual(phrases(all), ['finished 1 task', 'approved 1 feature', 'moved 1 task to the trash', 'restored 1 task from the trash', 'and more']);
  assert.equal(awayLines(summary(all)).projects[0].text, 'Planner: Claude Code finished 1 task, approved 1 feature, moved 1 task to the trash, restored 1 task from the trash and more.');
});

test('away: at most 3 project lines, then how many more', () => {
  const projects = [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, name: `P${n}`, waiting: 0 }));
  const shown = awayLines(summary(projects.map((p) => line({ project_id: p.id })), projects));
  assert.deepEqual(shown.projects.map((p) => p.text), ['P1: Claude Code finished 1 task.', 'P2: Claude Code finished 1 task.', 'P3: Claude Code finished 1 task.']);
  assert.equal(shown.more, 'Changes in 2 more projects.');
});

test('away: changes outside any project are named, the rest counted', () => {
  const out = (summaryText: string) => line({ project_id: null as unknown as string, entity_id: null as unknown as string, kind: null as unknown as string, action: 'token', summary: summaryText, via: 'loop (full token)' });
  const one = summary([out('Changed the password'), out('Uploaded a picture')]);
  assert.deepEqual(one.outside, { named: ['changed the password'], others: 1 });
  assert.equal(awayLines(one).outside, 'Claude Code changed the password and made 1 other change.');
  const many = summary([line(), out('Created an access token'), out('Created an access token'), out('Revoked an access token')]);
  assert.equal(awayLines(many).outside, 'Claude Code also created 2 access tokens and revoked an access token.');
  assert.doesNotMatch(awayLines(many).outside!, /Recent activity/);
});

test('away: projects that are not listed count as moved to the trash', () => {
  const gone = [line({ project_id: 'gone', entity_id: null as unknown as string, kind: 'project', action: 'deleted' }), line({ project_id: 'gone' })];
  const s = summary(gone);
  assert.equal(s.trashedProjects, 1);
  assert.deepEqual(s.projects, []);
  assert.equal(awayLines(s).trashed, 'Claude Code moved 1 project to the trash.');
});

test('away: a project that is listed says what happened to it', () => {
  assert.deepEqual(phrases([line({ kind: 'project', action: 'restored' }), line({ kind: 'project', action: 'deleted' })]), ['moved this project to the trash', 'restored this project']);
});

test('away: no sentence shows an id', () => {
  const s = summary([line({ id: 'h-secret', entity_id: 'e-secret' }), line({ project_id: 'p-secret' }), line({ project_id: null as unknown as string, action: 'token', summary: 'POST /api/x/secret' })]);
  assert.doesNotMatch(JSON.stringify(Object.values(awayLines(s)).flat().map((x) => (typeof x === 'object' ? x.text : x))), /secret|p1\b/);
});

/** Newest first, one minute apart, all after 2026-12-02. */
const history = (n: number) => Array.from({ length: n }, (_, i) => line({ id: `x${i}`, at: new Date(Date.parse(LATER) + (n - i) * 60000).toISOString() }));
const pages = (all: HistoryItem[]) => {
  const asked: number[] = [];
  return { asked, fetch: async (offset: number) => { asked.push(offset); return all.slice(offset, offset + 200); } };
};

test('away loader: stops at the first entry already seen', async () => {
  const p = pages([...history(250), line({ at: SEEN }), ...history(300)]);
  const r = await awayHistory(p.fetch, SEEN);
  assert.deepEqual(p.asked, [0, 200]);
  assert.equal(r.items.length, 250);
  assert.equal(r.cut, false);
  assert.equal(r.anything, true);
});

test('away loader: stops at a short page', async () => {
  const p = pages(history(10));
  const r = await awayHistory(p.fetch, SEEN);
  assert.deepEqual(p.asked, [0]);
  assert.equal(r.items.length, 10);
  assert.equal(r.cut, false);
});

test('away loader: stops after 5 pages and says there was more', async () => {
  const p = pages(history(1500));
  const r = await awayHistory(p.fetch, SEEN);
  assert.deepEqual(p.asked, [0, 200, 400, 600, 800]);
  assert.equal(r.items.length, 1000);
  assert.equal(r.cut, true);
});

test('away loader: drops an entry the next page repeats', async () => {
  const all = history(201);
  const r = await awayHistory(async (offset) => (offset ? all.slice(199) : all.slice(0, 200)), SEEN);
  assert.equal(r.items.length, 201);
  assert.equal(new Set(r.items.map((x) => x.id)).size, 201);
});

test('away loader: with nothing seen yet, reads one page and only finds the time to count from', async () => {
  const all = history(500);
  const p = pages(all);
  const r = await awayHistory(p.fetch, null);
  assert.deepEqual(p.asked, [0]);
  assert.equal(r.newestAt, all[0].at);
  assert.equal(r.anything, false);
  assert.equal(r.cut, false);
  const s = awaySummary(r.items, null, P);
  assert.equal(s.anything, false);
  assert.equal(s.newestAt, all[0].at);
});
