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
const card: string = '../web/src/install-card.tsx';
const { InstallHelp } = await import(card);

const installClasses = (step: 'offered' | 'asking'): string[] => {
  const html = renderToStaticMarkup(createElement(InstallHelp, { step, secure: true, onInstall: () => {} }));
  const match = /<button[^>]*class="([^"]*)"[^>]*>Install<\/button>/.exec(html);
  assert.ok(match, 'the Install button is drawn');
  return match[1].split(/\s+/);
};

test('Install button: 44 px for touch, the normal button height with a mouse', () => {
  const classes = installClasses('offered');
  assert.ok(classes.includes('min-h-11'), 'keeps the 44 px height for touch');
  assert.ok(classes.includes('pointer-fine:min-h-0'), 'a mouse gets the normal button height');
  assert.ok(!classes.some((c) => /^(min-h|h)-/.test(c) && c !== 'min-h-11'), 'no other fixed height');
});

test('Install button: as wide as its label, never stretched', () => {
  const classes = installClasses('offered');
  assert.ok(classes.includes('w-fit'), 'sized to its label');
  assert.ok(classes.includes('self-start'), 'not stretched by a flex or grid parent');
  assert.ok(!classes.some((c) => /^(w|min-w|flex-1|grow|basis|self-stretch)\b/.test(c) && c !== 'w-fit'), 'nothing that widens it');
});

test('Install button: the same sizing while the browser is asking', () => {
  assert.deepEqual(installClasses('asking').filter((c) => /min-h|w-fit|self-start/.test(c)).sort(), installClasses('offered').filter((c) => /min-h|w-fit|self-start/.test(c)).sort());
});
