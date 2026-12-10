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
const file: string = '../web/src/pages-projects.tsx';
const { FirstRun } = await import(file);
const { MemoryRouter } = await import('react-router-dom');
const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(FirstRun)));

test('first run: says what Kaiju Planner is for, then three numbered steps', () => {
  assert.match(html, /plan what you build with Claude Code.*until you approve it/);
  assert.equal(html.match(/<ol\b/g)?.length, 1);
  assert.equal(html.match(/<li\b/g)?.length, 3);
  assert.match(html, /Quick add/);
  assert.match(html, /Connect Claude Code/);
  assert.doesNotMatch(html, /token/i);
});

test('first run: links to a new project and to Settings, one Tab stop each', () => {
  assert.match(html, /<a[^>]*min-h-11[^>]*href="\/projects\/new"[^>]*>Start your first project<\/a>/);
  assert.match(html, /<a[^>]*tap-link[^>]*href="\/settings"/);
  assert.doesNotMatch(html, /<button/);
});

test('first run: with no projects the Overview shows only these steps', () => {
  const text = readFileSync(new URL('../web/src/overview.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('overview.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const body = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'Overview')!.getText();
  const empty = body.split('\n').find((l) => l.includes('ov.data.length === 0'))!;
  assert.match(empty, /^\s*if \(ov\.data\.length === 0\) return .*<FirstRun \/>/);
  assert.doesNotMatch(empty, /RecentActivity|Recent activity|New project|actions=/);
  assert.ok(body.indexOf(empty) < body.indexOf('<RecentActivity'), 'returns before Recent activity is drawn');
});
