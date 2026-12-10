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
