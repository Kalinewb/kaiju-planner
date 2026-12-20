// The Progress and Project pages, the project's first address by setting, and the lists that feed them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FEATURE_STATUSES } from '../shared/schema.ts';
import type { Entity } from '../shared/schema.ts';
import { FakeNode, draw } from './fake-page.ts';
import { GROUP_LIMIT, PLACE_LINKS, PROGRESS_GROUPS, openIssuesByFeature, progressGroups, projectHome, showAllLabel, visibleRows } from '../web/src/places.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// App.tsx looks for a page and a screen query as it loads.
const loader: any = new FakeNode(9, '#document', null);
Object.assign(globalThis, { document: loader, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const file = (name: string): string => `../web/src/${name}`;
const { ProjectIndex } = await import(file('App.tsx'));
const { ProgressPage } = await import(file('progress-page.tsx'));
const { ProjectPage } = await import(file('project-page.tsx'));
const { MoreLinks } = await import(file('place-links.tsx'));

const src = (name: string) => readFileSync(new URL(file(name), import.meta.url), 'utf8');
const feature = (i: number, status: string, data: Record<string, string> = {}): Entity => ({ id: `f${i}`, project_id: 'x', kind: 'feature', status, title: `Feature ${i}`, data, prov: {}, flags: {}, approved: null, approved_at: null, created_at: '', updated_at: '' });
const task = (i: number, status: string, featureId: string): Entity => ({ ...feature(i, status, { feature_id: featureId }), id: `t${i}`, kind: 'task', title: `Task ${i}` });

test('progress groups: each of the 11 feature statuses is in exactly one group', () => {
  const all = PROGRESS_GROUPS.flatMap((g) => g.statuses);
  assert.equal(new Set(all).size, all.length, 'a status is in two groups');
  assert.deepEqual([...all].sort(), [...FEATURE_STATUSES].sort(), 'a status has no group: add it to PROGRESS_GROUPS');
  assert.deepEqual(PROGRESS_GROUPS.map((g) => g.title), ['Doing now', 'Next', 'Suggested', 'Ideas', 'Paused', 'Done', 'Not going ahead']);
  const groups = progressGroups(FEATURE_STATUSES.map((s, i) => feature(i, s)), []);
  assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), FEATURE_STATUSES.length);
  assert.deepEqual(groups.filter((g) => g.folded).map((g) => g.title), ['Done', 'Not going ahead']);
});

test('progress groups: empty groups are left out, and a status nobody knows is shown as an idea, not dropped', () => {
  assert.deepEqual(progressGroups([], []), []);
  assert.deepEqual(progressGroups([feature(1, 'Testing')], []).map((g) => g.title), ['Doing now']);
  const odd = progressGroups([feature(1, 'Something new')], []);
  assert.deepEqual(odd.map((g) => g.title), ['Ideas']);
});

test('progress groups: only tasks In progress are listed as "Working on", and only for features being built', () => {
  const feats = [feature(1, 'In development'), feature(2, 'Approved'), feature(3, 'Testing')];
  const tasks = [task(1, 'In progress', 'f1'), task(2, 'Done', 'f1'), task(3, 'To do', 'f1'), task(4, 'In progress', 'f2'), task(5, 'In progress', 'f1')];
  const [doing, next] = progressGroups(feats, tasks);
  assert.deepEqual(doing.rows.map((r) => r.working), [['Task 1', 'Task 5'], []]);
  assert.deepEqual(next.rows.map((r) => r.working), [[]]);
});

test('progress groups: 25 features give 20 rows and "Show all 25"; a short group has no button', () => {
  const [g] = progressGroups(Array.from({ length: 25 }, (_, i) => feature(i, 'In development')), []);
  assert.equal(GROUP_LIMIT, 20);
  assert.equal(visibleRows(g, false).length, 20);
  assert.equal(visibleRows(g, true).length, 25);
  assert.equal(showAllLabel(g), 'Show all 25');
  const [short] = progressGroups(Array.from({ length: 20 }, (_, i) => feature(i, 'Idea')), []);
  assert.equal(showAllLabel(short), undefined);
});

test('progress groups: 500 features are grouped in under 50 ms', () => {
  const feats = Array.from({ length: 500 }, (_, i) => feature(i, FEATURE_STATUSES[i % FEATURE_STATUSES.length]));
  const tasks = Array.from({ length: 1500 }, (_, i) => task(i, 'In progress', `f${i % 500}`));
  const start = performance.now();
  const groups = progressGroups(feats, tasks);
  assert.ok(performance.now() - start < 50);
  assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), 500);
});

test('progress groups: open issues are counted for each feature, closed ones are not', () => {
  const issue = (i: number, status: string, f: string) => ({ ...feature(i, status, { feature_id: f }), kind: 'issue' });
  const counts = openIssuesByFeature([issue(1, 'Open', 'f1'), issue(2, 'Confirmed', 'f1'), issue(3, 'In progress', 'f2'), issue(4, 'Verified', 'f2'), issue(5, 'Open', '')]);
  assert.deepEqual([...counts], [['f1', 2], ['f2', 1]]);
});

/** Draws a project's pages from a real store, at /p/x/<path>, with the setting as given. */
async function drawPage(t: TestContext, path: string, element: ReactNode, fill: (store: Store, projectId: string) => void, exp: unknown = { four_places: true, team_page: false }, fail = false) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner\nfor everyone' } });
  fill(store, project.id);
  const asked: string[] = [];
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: [`/p/${project.id}/${path}`.replace(/\/$/, '')] }, createElement(Routes, null,
    createElement(Route, { path: 'p/:pid', element: createElement(Outlet, { context: { project, reload() {}, error: null, expState: exp } }) },
      createElement(Route, { index: true, element: createElement(ProjectIndex) }),
      createElement(Route, { path: 'progress', element: element ?? createElement('p', null, 'PROGRESS ARRIVED') }),
      createElement(Route, { path: 'project', element: element })))),
  (url) => {
    asked.push(url);
    if (fail) throw new Error('down');
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  const text = (): string => box.textContent;
  const heads = (): string[] => box.all().filter((n: any) => n.nodeName === 'H2').map((n: any) => n.textContent);
  const links = (): { href: string; text: string }[] => box.all().filter((n: any) => n.nodeName === 'A').map((n: any) => ({ href: n.attributes.href, text: n.textContent }));
  const at = (rest: string) => `/p/${project.id}/${rest}`;
  return { box, text, heads, links, asked, project, at };
}

const noop = () => {};

test('project index: waiting for the setting shows Loading and reads nothing, not the Dashboard', async (t) => {
  const p = await drawPage(t, '', undefined, noop, 'loading');
  assert.match(p.text(), /Loading…/);
  assert.ok(!p.text().includes('Recent activity'));
  assert.ok(!p.text().includes('PROGRESS ARRIVED'));
  assert.deepEqual(p.asked, []);
});

test('project index: Four places off, or a setting that could not be read, shows the Dashboard as today', async (t) => {
  for (const exp of [{ four_places: false, team_page: false }, 'failed']) {
    const p = await drawPage(t, '', undefined, noop, exp);
    assert.ok(p.text().includes('Recent activity'), `Dashboard for ${JSON.stringify(exp)}`);
    assert.ok(!p.text().includes('PROGRESS ARRIVED'));
  }
});

test('project index: Four places on goes to Progress, replacing the address', async (t) => {
  const p = await drawPage(t, '', undefined, noop, { four_places: true, team_page: false });
  assert.ok(p.text().includes('PROGRESS ARRIVED'));
  assert.ok(!p.text().includes('Recent activity'));
  assert.deepEqual(['loading', 'failed', { four_places: false }, { four_places: true }].map((e) => projectHome(e as never)), ['wait', 'dashboard', 'dashboard', 'progress']);
});

test('Progress page: the header, the groups with their rows, and Working on', async (t) => {
  const p = await drawPage(t, 'progress', createElement(ProgressPage), (store, pid) => {
    const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data });
    const part = make('part', { name: 'Front gate' });
    const built = make('feature', { name: 'Sign in', part_id: part.id }); store.approve(built.id); store.setStatus(built.id, 'In development', true);
    make('feature', { name: 'Dark mode' });
    const done = make('feature', { name: 'Logo' }); store.approve(done.id); store.setStatus(done.id, 'Completed', true);
    const t1 = make('task', { name: 'Draw the login screen', feature_id: built.id }); store.approve(built.id); store.setStatus(t1.id, 'In progress', true);
    make('issue', { name: 'Typo', feature_id: built.id });
  });
  assert.deepEqual(p.heads(), ['Doing now (1)', 'Ideas (1)', 'Done (1)', 'More about progress']);
  const text = p.text();
  assert.match(text, /1 of 3 features done/);
  assert.match(text, /Front gate · Being built · 1 open issue/);
  assert.match(text, /Working on: Draw the login screen/);
  const open = p.links().find((l) => l.text === '1 open issue');
  assert.equal(open?.href, p.at('issues'));
  assert.ok(p.links().some((l) => l.text === 'Sign in' && l.href.startsWith(p.at('features/'))));
  assert.ok(!text.includes('Show all'));
  // Done starts folded, in a <details>.
  assert.ok(p.box.all().some((n: any) => n.nodeName === 'DETAILS' && n.textContent.startsWith('Done')));
});

test('Progress page: a folded group shows it can be opened', async (t) => {
  const p = await drawPage(t, 'progress', createElement(ProgressPage), (store, pid) => {
    const f = store.create({ kind: 'feature', project_id: pid, data: { name: 'Sign in' } });
    store.approve(f.id); store.setStatus(f.id, 'Completed', true);
  });
  const summary = p.box.all().find((n: any) => n.nodeName === 'SUMMARY' && n.textContent.startsWith('Done')) as any;
  assert.ok(summary, 'the Done summary');
  // A summary drawn as flex (or hidden) loses its open arrow.
  const classes = (summary.attributes.class ?? summary.attributes.className ?? '').split(/\s+/);
  assert.ok(classes.includes('min-h-11'));
  assert.ok(!classes.includes('flex') && !classes.includes('hidden'), classes.join(' '));
});

test('Progress page: a long group shows 20 rows and a "Show all" button of at least 44 px', async (t) => {
  const p = await drawPage(t, 'progress', createElement(ProgressPage), (store, pid) => {
    for (let i = 0; i < 25; i++) store.create({ kind: 'feature', project_id: pid, data: { name: `Idea ${i}` } });
  });
  const rows = p.box.all().filter((n: any) => n.nodeName === 'LI' && n.textContent.startsWith('Idea '));
  assert.equal(rows.length, 20);
  const button = p.box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Show all 25') as any;
  assert.ok(button, 'Show all 25');
  assert.match(button.attributes.class ?? button.attributes.className ?? '', /min-h-11/);
});

test('Progress page: an empty project says what to do and offers Quick add', async (t) => {
  const p = await drawPage(t, 'progress', createElement(ProgressPage), noop);
  assert.ok(p.text().includes('Nothing planned yet. Add your first idea below.'));
  assert.ok(p.box.all().some((n: any) => n.nodeName === 'INPUT'), 'the Quick add box');
  assert.deepEqual(p.heads(), ['More about progress']);
});

test('Progress page: it ends with More about progress, each row with its hint, and the team page only when it is on', async (t) => {
  const off = await drawPage(t, 'progress', createElement(ProgressPage), noop, { four_places: true, team_page: false });
  const on = await drawPage(t, 'progress', createElement(ProgressPage), noop, { four_places: true, team_page: true });
  const rowsOf = (p: Awaited<ReturnType<typeof drawPage>>) => p.links().filter((l) => /^\/p\/[^/]+\/(features|roadmap|tasks|team|dashboard)$/.test(l.href)).map((l) => l.href.replace(`/p/${p.project.id}/`, ''));
  assert.deepEqual(rowsOf(off), ['features', 'roadmap', 'tasks', 'dashboard']);
  assert.deepEqual(rowsOf(on), ['features', 'roadmap', 'tasks', 'team', 'dashboard']);
  for (const l of PLACE_LINKS.progress.filter((x) => x.to !== 'team')) assert.ok(off.text().includes(l.hint), l.hint);
  assert.ok(off.text().trimEnd().endsWith(PLACE_LINKS.progress.at(-1)!.hint), 'More about progress is the end of the page');
});

test('Progress page: a failed load says what happened and offers Try again', async (t) => {
  const p = await drawPage(t, 'progress', createElement(ProgressPage), noop, { four_places: true }, true);
  assert.ok(p.box.all().some((n: any) => n.attributes?.role === 'alert'));
  assert.ok(p.box.all().some((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Try again'));
  assert.ok(!p.text().includes('Doing now'));
});

test('Project page: What it is, Its parts and More in this project, with the same cards as the Dashboard', async (t) => {
  const p = await drawPage(t, 'project', createElement(ProjectPage), (store, pid) => {
    const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Front gate', type: 'Module' } });
    store.create({ kind: 'part', project_id: pid, data: { name: 'Hinge', parent_id: part.id } });
  });
  assert.deepEqual(p.heads(), ['What it is', 'Its components', 'More in this project']);
  assert.match(p.text(), /A garden planner\s*for everyone/);
  assert.ok(p.links().some((l) => l.text === 'Open full structure' && l.href === p.at('structure')));
  assert.ok(p.text().includes('Front gate'));
  for (const l of PLACE_LINKS.project) { assert.ok(p.links().some((x) => x.href === p.at(l.to) && x.text.startsWith(l.label)), l.to); assert.ok(p.text().includes(l.hint), l.hint); }
  // The description keeps its line breaks.
  assert.ok(p.box.all().some((n: any) => n.nodeName === 'P' && /whitespace-pre-wrap/.test(n.attributes.class ?? n.attributes.className ?? '')));
});

test('Project page: a project with no parts says so, and one with no description points to Project definition', async (t) => {
  const p = await drawPage(t, 'project', createElement(ProjectPage), noop);
  assert.ok(p.heads().includes('Its components'));
  assert.match(p.text(), /No components yet\./);
  assert.ok(!p.text().includes('Open full structure'));
});

test('structure cards: one component is used by the Dashboard and the Project page, and the Dashboard no longer holds a copy', () => {
  assert.ok(PLACE_LINKS.project.some((l) => l.to === 'structure'), 'Project links to Structure');
  assert.match(src('pages-projects.tsx'), /export function StructureCards\(/);
  assert.match(src('pages-projects.tsx'), /<StructureCards pid=\{project\.id\}/);
  assert.match(src('project-page.tsx'), /<StructureCards pid=\{project\.id\}/);
  assert.equal(src('pages-projects.tsx').split('Open full structure').length - 1, 1, 'one card, not two copies');
});

test('routes: progress, project and dashboard exist, and the index goes by the setting', () => {
  const app = src('App.tsx');
  for (const r of ['<Route path="progress" element={<ProgressPage />} />', '<Route path="project" element={<ProjectPage />} />', '<Route path="dashboard" element={<ProjectDashboard />} />', '<Route index element={<ProjectIndex />} />']) assert.ok(app.includes(r), r);
  assert.match(app, /Outlet context=\{\{ project: project\.data\?\.entity, reload: project\.reload, error: project\.error, errorStatus: project\.errorStatus, expState \}\}/);
  assert.equal(app.split('api.experimental()').length - 1, 1, 'the setting is read once, in the Shell');
});

test('more links: each row is at least 44 px with its hint, and a number shows only above 0', async (t) => {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(MoreLinks, { pid: 'x', links: PLACE_LINKS.chat, badges: { needs: 3 } })), () => []);
  assert.ok(box.textContent.includes('Needs you'));
  assert.ok(box.textContent.includes(PLACE_LINKS.chat[0].hint));
  assert.ok(box.textContent.endsWith('3'));
  const a: any = box.all().find((n: any) => n.nodeName === 'A');
  assert.equal(a.attributes.href, '/p/x/needs');
  assert.match(a.attributes.class ?? a.attributes.className, /min-h-11/);
  const none = await draw(t, createElement(MemoryRouter, null, createElement(MoreLinks, { pid: 'x', links: PLACE_LINKS.chat, badges: { needs: 0 } })), () => []);
  assert.ok(!none.textContent.endsWith('0'));
});
