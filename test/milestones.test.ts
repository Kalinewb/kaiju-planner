// The Dashboard's "Upcoming milestones": late work stays listed, and an empty list says why truthfully.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { localDay, milestones } from '../shared/milestones.ts';
import type { Entity } from '../shared/schema.ts';
import { draw } from './fake-page.ts';

// West of Greenwich, where the evening's date is a day behind the UTC date.
process.env.TZ = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-03T02:00:00Z');

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const projectsFile: string = '../web/src/pages-projects.tsx';
const { ProjectDashboard } = await import(projectsFile);
const datesFile: string = '../web/src/dates.ts';
const { fmtDay } = await import(datesFile);

const NO_DATES = /No dates entered/;
const ALL_DONE = /Every roadmap phase with a planned end is completed\./;

const phase = (title: string, end: string, status = 'Not started') => ({ title, status, data: { name: title, end } }) as unknown as Entity;
const rows = (list: Entity[], today: string) => milestones(list, today).list.map((m) => [m.phase.title, m.overdue]);

test('milestones: late phases lead and are marked, then the rest by date; completed and undated ones are left out', () => {
  const list = [phase('Later', '2027-02-01'), phase('Late', '2026-11-20', 'In progress'), phase('Done', '2026-10-01', 'Completed'),
    phase('Today', '2026-12-02'), phase('Undated', ''), phase('Oldest', '2026-09-01', 'On hold'), phase('Done soon', '2027-01-01', 'Completed')];
  assert.deepEqual(rows(list, '2026-12-02'), [['Oldest', true], ['Late', true], ['Today', false], ['Later', false]]);
});

test('milestones: only a project with no end date at all counts as undated', () => {
  assert.equal(milestones([], '2026-12-02').dated, false);
  assert.equal(milestones([phase('Undated', '')], '2026-12-02').dated, false);
  assert.equal(milestones([phase('Done', '2026-10-01', 'Completed'), phase('Undated', '')], '2026-12-02').dated, true);
});

test('milestones: today is the date on this device, not the UTC date', (t) => {
  t.after(() => { process.env.TZ = 'America/Los_Angeles'; });
  const ends = [phase('Launch', '2026-12-02')];
  assert.equal(localDay(new Date(NOW)), '2026-12-02');
  assert.deepEqual(rows(ends, localDay(new Date(NOW))), [['Launch', false]]);
  process.env.TZ = 'Pacific/Auckland';
  assert.equal(localDay(new Date(NOW)), '2026-12-03');
  assert.deepEqual(rows(ends, localDay(new Date(NOW))), [['Launch', true]]);
});

/** Draws the Dashboard with these phases at 6 pm on 2 December in Los Angeles, and returns the milestones card's words. */
async function card(t: TestContext, phases: { name: string; end?: string; status?: string }[]) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  for (const { status, ...data } of phases) {
    const made = store.create({ kind: 'phase', project_id: project.id, data });
    if (status) store.setStatus(made.id, status, true);
  }
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project, reload() {} } }) }, createElement(Route, { path: '*', element: createElement(ProjectDashboard) })))),
  (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  return box.all().find((n: any) => n.nodeName === 'H2' && n.textContent === 'Upcoming milestones')!.parentNode!.textContent as string;
}

test('Dashboard: a late phase is shown in words, and one ending today is not late', async (t) => {
  const words = await card(t, [{ name: 'Launch', end: '2026-12-02' }, { name: 'Groundwork', end: '2026-11-20' }]);
  assert.ok(words.includes(`Groundwork: past its planned end of ${fmtDay('2026-11-20')}`), words);
  assert.ok(words.includes(`Launch: ends ${fmtDay('2026-12-02')}`), words);
  assert.ok(words.indexOf('Groundwork') < words.indexOf('Launch'), words);
  assert.doesNotMatch(words, NO_DATES);
  assert.doesNotMatch(words, ALL_DONE);
});

test('Dashboard: with no end date it says no dates were entered', async (t) => {
  const words = await card(t, [{ name: 'Someday' }]);
  assert.match(words, NO_DATES);
  assert.doesNotMatch(words, ALL_DONE);
});

test('Dashboard: when every dated phase is completed it says that instead', async (t) => {
  const words = await card(t, [{ name: 'Groundwork', end: '2026-11-20', status: 'Completed' }, { name: 'Someday' }]);
  assert.match(words, ALL_DONE);
  assert.doesNotMatch(words, NO_DATES);
});
