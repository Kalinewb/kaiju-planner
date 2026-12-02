// The login screen has one top-level heading, "Kaiju Planner", so screen readers can find it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { draw } from './fake-page.ts';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const { Login } = await import(appFile);

for (const passwordSet of [true, false]) {
  test(`login heading: Kaiju Planner is the page's only h1 (password set: ${passwordSet})`, async (t) => {
    const page = await draw(t, createElement(Login, { onDone: () => {} }), () => ({ authenticated: false, passwordSet }));
    const headings = page.all().filter((n) => /^H[1-6]$/.test(n.nodeName));
    assert.deepEqual(headings.map((n) => [n.nodeName, n.textContent]), [['H1', 'Kaiju Planner']]);
    assert.match(headings[0].attributes.class, /(^| )text-lg( |$)/, 'same size as before');
    assert.match(headings[0].attributes.class, /(^| )font-semibold( |$)/, 'same weight as before');
  });
}
