import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const ui: string = '../web/src/ui.tsx';
const { LoadState } = await import(ui);

const read = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
/** The source of one top-level function, so that one page cannot pass on another's code. */
function page(file: string, name: string) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found, `${name} is in ${file}`);
  return found.getText();
}

test('page load states: a failed page says what happened and offers Try again', () => {
  const html = renderToStaticMarkup(createElement(LoadState, { error: "Can't reach your planner right now.", onRetry: () => {} }));
  assert.match(html, /role="alert"/);
  assert.match(html, /reach your planner right now\./);
  assert.match(html, />Try again<\/button>/);
});

// The first list is the page's main one. The page waits for all of `needs`; Try again also asks for `also`.
const PAGES: { file: string; name: string; needs: string[]; also?: string[] }[] = [
  { file: 'pages-projects.tsx', name: 'ProjectDashboard', needs: ['sum', 'phases', 'feats', 'tasks', 'parts'] },
  { file: 'planning.tsx', name: 'Kanban', needs: ['tasks', 'feats', 'parts'] },
  { file: 'planning.tsx', name: 'Roadmap', needs: ['phases', 'feats', 'tasks', 'links', 'allParts', 'docs'] },
  { file: 'planning.tsx', name: 'Dependencies', needs: ['links', 'feats', 'parts', 'tasks', 'decisions'] },
  { file: 'issues.tsx', name: 'IssuesPage', needs: ['rows', 'parts', 'feats'] },
  { file: 'looks.tsx', name: 'LooksPage', needs: ['shots', 'parts', 'pages'] },
  { file: 'pages-misc.tsx', name: 'Collection', needs: ['items', 'parts', 'feats'] },
  { file: 'pages-misc.tsx', name: 'TrashPage', needs: ['rows'], also: ['ps'] },
];

for (const { file, name, needs, also = [] } of PAGES) {
  test(`page load states: ${name} waits for its lists, shows a failure and reloads them all`, () => {
    const body = page(file, name);
    const line = body.split('\n').find((l) => l.includes('<LoadState'));
    assert.ok(line, 'uses <LoadState');
    assert.match(line, /onRetry=\{/);
    const [, waits, shows, retry] = line.match(/^\s*if \((.*)\) return <LoadState error=\{(.*?)\} onRetry=\{(.*)\} \/>;$/) ?? [];
    assert.ok(retry, 'returns the load state instead of the page');
    assert.deepEqual(waits.split(' || '), needs.map((n) => `!${n}.data`));
    assert.deepEqual(shows.split(' ?? '), needs.map((n) => `${n}.error`));
    for (const n of [...needs, ...also]) assert.match(retry, new RegExp(`\\b${n}\\b`), `Try again reloads ${n}`);
    assert.ok(body.indexOf(line) < body.indexOf('<PageHeader'), 'comes before the board, list or empty message');
    // A hook after an early return would break the page the moment its data arrived.
    assert.doesNotMatch(body.slice(body.indexOf(line)), /^ {2}(const .*= )?use[A-Z]\w*\(/m);
  });
}

test('page load states: a project with no tasks is told how to add one', () => {
  assert.match(page('planning.tsx', 'Kanban'), /tasks\.data\.length === 0 \? <Empty>No tasks yet\. To add one, .*Add task.*New task \(with details\).*<\/Empty>/);
});

test('page load states: an empty Trash draws no empty box', () => {
  assert.match(page('pages-misc.tsx', 'TrashPage'), /rows\.data\.length === 0 \? <Empty>The trash is empty\.<\/Empty> : <Card/);
});

test('page load states: each of Decisions, Docs and Debt starts afresh, never showing the last list', () => {
  const routes = [...read('App.tsx').matchAll(/<Collection ([^>]*)\/>/g)].map((m) => m[1].trim());
  assert.ok(routes.length >= 3);
  for (const r of routes) assert.match(r, /^key="(\w+)" kind="\1"$/);
});
