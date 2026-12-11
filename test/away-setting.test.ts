// The "While you were away" switch in Settings → Experimental, and what the README says about it.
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
const { AwaySwitch } = await import('../web/src/pages-misc.tsx');
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('away setting: the switch is labelled, finger-sized, shows on or off, and says what it does', () => {
  const html = (on: boolean) => renderToStaticMarkup(createElement(AwaySwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /<strong>While you were away\.<\/strong> Shows on the Overview what Claude Code changed since you last looked, on this device\.<\/span><\/label>$/);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
});

test('away setting: Settings → Experimental shows the switch and saves away_summary', () => {
  const misc = read('web/src/pages-misc.tsx');
  assert.match(misc, /<AwaySwitch on=\{st\.data\.away_summary\} busy=\{busy\} onChange=\{\(away_summary\) => save\(\{ away_summary \}, 'While you were away'\)\} \/>/);
  assert.match(misc, /async function save\(change: [^)]*\{ away_summary: boolean \}[^)]*, name: string\)/);
});

test('away setting: the README says what it shows and where to turn it on', () => {
  const readme = read('README.md');
  assert.ok(readme.includes('While you were away shows what Claude Code did since you last pressed Got it on this device; Recent activity shows the newest changes, whoever made them.'));
  assert.match(readme, /switch on \*\*While you were away\*\* in \*\*Settings → Experimental\*\*/);
});
