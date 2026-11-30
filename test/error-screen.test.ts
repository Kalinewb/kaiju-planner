import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { CRASHED, WORKING, clearsCrash } from '../web/src/crash.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const path: string = '../web/src/error-screen.tsx';
const { CrashCatcher, ErrorBoundary } = await import(path);

/** A catcher in the given state, with what it draws and what it asks React to change. */
function catcher(state: typeof WORKING, visit = 'a') {
  const c = new CrashCatcher({ visit, children: 'PAGE CONTENT' });
  c.state = state;
  const changes: unknown[] = [];
  c.setState = (s: unknown) => { changes.push(s); };
  const html = () => renderToStaticMarkup(createElement(MemoryRouter, null, c.render()));
  return { c, changes, html };
}

test('error screen: moving to another page clears an error that was showing', () => {
  assert.equal(clearsCrash(CRASHED, 'a', 'b'), true);
});

test('error screen: staying on the page keeps the error', () => {
  assert.equal(clearsCrash(CRASHED, 'a', 'a'), false);
});

test('error screen: a move that opens a crashing page keeps its error instead of drawing it again', () => {
  assert.equal(clearsCrash(WORKING, 'a', 'b'), false);
});

test('error screen: any crash is caught, and nothing about the error is kept', () => {
  assert.deepEqual(CrashCatcher.getDerivedStateFromError(new Error('secret id 123')), { crashed: true });
});

test('error screen: the app shows as usual until something crashes', () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ErrorBoundary, null, 'PAGE CONTENT')));
  assert.equal(html, 'PAGE CONTENT');
});

test('error screen: it says what happened and what to do, with a finger-sized Reload page button and a way out', () => {
  const html = catcher(CRASHED).html();
  assert.ok(!html.includes('PAGE CONTENT'));
  assert.match(html, /role="alert"/);
  assert.match(html, />This page stopped working</);
  assert.match(html, /Reload the page to try again\./);
  assert.match(html, /<button[^>]*min-h-11[^>]*>Reload page<\/button>/);
  assert.match(html, /<a[^>]*min-h-11[^>]*href="\/"[^>]*>[^<]*Go to Overview<\/a>/);
});

test('error screen: the catcher lets go of the error only after a move to another page', () => {
  const moved = catcher(CRASHED, 'b');
  moved.c.componentDidUpdate({ visit: 'a' }, CRASHED);
  assert.deepEqual(moved.changes, [WORKING]);
  for (const [before, from] of [[CRASHED, 'b'], [WORKING, 'a']] as const) {
    const kept = catcher(CRASHED, 'b');
    kept.c.componentDidUpdate({ visit: from }, before);
    assert.deepEqual(kept.changes, []);
  }
});

test('error screen: it goes around the whole app, inside the router', () => {
  const main = readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8');
  assert.match(main, /<BrowserRouter><ErrorBoundary><App \/><\/ErrorBoundary><\/BrowserRouter>/);
});
