import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { ReactNode } from 'react';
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
const render = (props: { error: string | null; onRetry?: () => void }, children?: ReactNode) => renderToStaticMarkup(createElement(LoadState, props, children));

test('load state: while loading it says so to everyone, with nothing to press', () => {
  const html = render({ error: null, onRetry: () => {} });
  assert.match(html, /role="status"[^>]*>Loading…</);
  assert.ok(!html.includes('<button'));
});

test('load state: a failure shows the message and a finger-sized Try again button', () => {
  const html = render({ error: "Can't reach your planner right now.", onRetry: () => {} });
  assert.match(html, /role="alert"/);
  assert.match(html, /reach your planner right now\./);
  assert.match(html, /<button[^>]*min-h-11[^>]*>Try again<\/button>/);
  assert.ok(!html.includes('Loading'));
});

test('load state: without a retry it shows the message and the given links only', () => {
  const html = render({ error: 'This project is not here any more.' }, createElement('a', { href: '/trash' }, 'Trash'));
  assert.match(html, /not here any more\..*href="\/trash"/);
  assert.ok(!html.includes('Try again'));
});

test('load state: no screen prints its own Loading… and forgets about failures', () => {
  const dir = new URL('../web/src/', import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f !== 'ui.tsx');
  assert.ok(files.includes('App.tsx'));
  const bare = files.filter((f) => readFileSync(new URL(f, dir), 'utf8').includes('Loading…</p>'));
  assert.deepEqual(bare, [], 'use <LoadState error={...} onRetry={...} /> from ui.tsx instead');
});

/** Whether the code, comments aside, holds the words Loading…: as screen text, a string or part of a template. */
function printsLoading(code: string): boolean {
  const found = (node: ts.Node): boolean =>
    ((ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)) && node.text.includes('Loading…'))
    || !!ts.forEachChild(node, (child) => found(child) || undefined);
  return found(ts.createSourceFile('screen.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
}

test('load state: no screen prints its own Loading… in any form', () => {
  for (const code of ["'Loading…'}</p>", "<p>{e ? 'Failed' : 'Loading…'}</p>", '<p>Loading…</p>', '`Loading… ${name}`']) assert.ok(printsLoading(code), code);
  assert.ok(!printsLoading('// "Loading…"\n/** Loading… */\nconst a = <p>{/* Loading… */}</p>;'));
  const dir = new URL('../web/src/', import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && f !== 'ui.tsx');
  assert.ok(files.includes('App.tsx'));
  const own = files.filter((f) => printsLoading(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(own, [], 'use <LoadState error={...} onRetry={...} /> from ui.tsx instead');
});
