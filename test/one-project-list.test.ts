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
