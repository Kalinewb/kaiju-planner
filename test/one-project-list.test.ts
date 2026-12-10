import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/pages-projects.tsx';
const { matchProjects, SEARCH_FROM } = await import(file);
const { Overview, OverviewBody } = await import(file);
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { MemoryRouter } = await import('react-router-dom');

const row = (title: string, description: string) => ({ project: { title, data: { description } }, summary: {} });
const list = [row('Garden Planner', 'Plan the beds'), row('Recipes', 'Keep my FAVOURITE dishes'), row('Taxes', 'Receipts')];

test('matchProjects matches the title, ignoring capitals', () => {
  assert.deepEqual(matchProjects(list, 'garden'), [list[0]]);
  assert.deepEqual(matchProjects(list, 'RECIPES'), [list[1]]);
});

test('matchProjects matches the description, ignoring capitals', () => {
  assert.deepEqual(matchProjects(list, 'favourite'), [list[1]]);
  assert.deepEqual(matchProjects(list, 'BEDS'), [list[0]]);
});

test('matchProjects returns everything for an empty search and nothing for no match', () => {
  assert.deepEqual(matchProjects(list, ''), list);
  assert.deepEqual(matchProjects(list, 'zebra'), []);
});

test('the search box is worth showing from 5 projects', () => {
  assert.equal(SEARCH_FROM, 5);
});

test('the project filter is written once in pages-projects.tsx', () => {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.equal(src.split('.toLowerCase().includes(q.toLowerCase())').length - 1, 1);
});

const projects = (n: number) => Array.from({ length: n }, (_, i) => ({
  project: { id: `p${i}`, title: `Project ${i}`, status: 'Idea', data: { description: '' } },
  summary: { features: 1, featuresCompleted: 1, featuresInDevelopment: 0, featuresAwaitingApproval: 0, issuesOpen: 2 },
}));
const body = (n: number, oneList: boolean, q = '') => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(OverviewBody, { items: projects(n), recent: 'recent lines', oneList, q, setQ() {} })));
const searchBox = /<input[^>]*aria-label="Search projects"/;

test('one project list: on with 5 projects shows a search box between the totals and the cards', () => {
  const html = body(5, true);
  assert.match(html, searchBox);
  const at = html.search(searchBox);
  assert.ok(html.indexOf('Open issues') < at && at < html.indexOf('Project 0'));
});

test('one project list: no search box with 4 projects, or with the switch off', () => {
  assert.doesNotMatch(body(4, true), searchBox);
  assert.doesNotMatch(body(10, false), searchBox);
});

test('one project list: a search that is not shown hides no project', () => {
  for (const html of [body(4, true, 'zzz'), body(10, false, 'zzz')]) {
    assert.match(html, /Project 3/);
    assert.doesNotMatch(html, /No projects match/);
  }
});

test('one project list: a search with no match says so, offers to clear it, and the totals count every project', () => {
  const html = body(5, true, 'zzz');
  assert.match(html, /No projects match &quot;zzz&quot;\./);
  assert.match(html, /<button[^>]*min-h-11[^>]*>Clear search<\/button>/);
  assert.doesNotMatch(html, /Project 0/);
  assert.match(html, />5<\/div><div[^>]*>Features done</);
  assert.match(html, />10<\/div><div[^>]*>Open issues</);
});

test('one project list: the Overview is exported beside its body', () => {
  assert.equal(typeof Overview, 'function');
});

// The menu, the /projects address and the Settings switch.
import { FakeNode, draw } from './fake-page.ts';
// App.tsx looks for a page and a screen query as it loads.
Object.assign(globalThis, { document: new FakeNode(9, '#document', null), matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const appFile: string = '../web/src/App.tsx';
const { projectsRoute, ProjectsPage } = await import(appFile);
const { Routes, Route, Outlet, useLocation } = await import('react-router-dom');
const miscFile: string = '../web/src/pages-misc.tsx';
const { OneProjectListSwitch } = await import(miscFile);
const appSource = readFileSync(new URL(appFile, import.meta.url), 'utf8');

test('projectsRoute: waits while loading, lists when failed or off, goes to the Overview when on', () => {
  assert.equal(projectsRoute('loading'), 'wait');
  assert.equal(projectsRoute('failed'), 'list');
  assert.equal(projectsRoute({ four_places: false }), 'list');
  assert.equal(projectsRoute({ four_places: false, one_project_list: false }), 'list');
  assert.equal(projectsRoute({ four_places: false, one_project_list: true }), 'overview');
});

test('one project list: with the switch on, /projects ends at the Overview', async (t) => {
  let at = '';
  const Where = () => { at = useLocation().pathname; return null; };
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: ['/projects'] }, createElement(Where), createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { expState: { four_places: false, one_project_list: true } } }) },
      createElement(Route, { index: true, element: createElement('p', null, 'OVERVIEW ARRIVED') }),
      createElement(Route, { path: 'projects', element: createElement(ProjectsPage) })))), () => ({}));
  assert.equal(at, '/');
  assert.match(box.textContent, /OVERVIEW ARRIVED/);
});

test('one project list: the menu hides My projects only when on, and the switches are read on every page', () => {
  const aside = appSource.slice(appSource.indexOf('<aside'), appSource.indexOf('</aside>'));
  assert.match(aside, /experimental\.data\?\.one_project_list === true \? null : <NavLink to="\/projects"/);
  assert.equal(aside.split('to="/projects"').length - 1, 1);
  assert.match(appSource, /const experimental = useAsync\(\(\) => api\.experimental\(\), \[pid, loc\.pathname\]\);/);
  assert.match(appSource, /path="projects" element=\{<ProjectsPage \/>\}/);
});

test('one project list: the Settings switch is finger-sized, says what it does, and is on the page', () => {
  const html = (on: boolean) => renderToStaticMarkup(createElement(OneProjectListSwitch, { on, busy: false, onChange() {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /One project list\..*Show your projects only on the Overview, with search, and take My projects out of the menu\./);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
  assert.match(readFileSync(new URL(miscFile, import.meta.url), 'utf8'), /<OneProjectListSwitch on=\{st\.data\.one_project_list\}/);
});
