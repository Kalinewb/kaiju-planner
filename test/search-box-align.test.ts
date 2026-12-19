import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/palette.tsx';
const { CommandPalette } = await import(page);

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
/** The horizontal padding classes in a class list, without the `!` that wins over the base input style. */
const sidePadding = (className: string) => className.split(/\s+/).filter((c) => /^!?p[xlr]-/.test(c)).map((c) => c.replace(/^!/, ''));

test('search box: the text lines up with the hint and the results below it', async (t) => {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(CommandPalette, { open: true, onClose: () => {} })), () => []);
  globalThis.fetch = ((url: string) => Promise.resolve(new Response(url.includes('q=')
    ? JSON.stringify([{ id: 'a', kind: 'feature', project_id: 'p', title: 'Alpha', data: {} }]) : '[]'))) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const input: any = box.all().find((n) => n.nodeName === 'INPUT')!;
  const hint = () => box.all().find((n) => n.attributes.role === 'status')!;

  // The hint row, before anything is typed.
  assert.ok(hint().textContent.length > 0, 'the hint is showing');
  const hintPadding = sidePadding(props(hint()).className);
  assert.deepEqual(hintPadding, ['px-4'], 'the hint pads 16 px on each side');

  // The input pads the same, and the `!` keeps the base input style (10 px) from winning.
  const inputClass: string = props(input).className;
  assert.ok(inputClass.split(/\s+/).includes('!px-4'), 'the input pads 16 px on each side, overriding the base style');
  assert.deepEqual(sidePadding(inputClass), hintPadding);

  // The result rows.
  await act(async () => props(input).onChange({ target: { value: 'al' } }));
  await act(async () => t.mock.timers.tick(180));
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise<void>((done) => setImmediate(done)); });
  const rows = box.all().filter((n) => n.attributes.role === 'option').map((n) => n.all().find((c) => c.nodeName === 'BUTTON')!);
  assert.ok(rows.length > 0, 'a result is showing');
  for (const row of rows) assert.deepEqual(sidePadding(props(row).className), sidePadding(inputClass));

  // The label, placeholder and focus outline stay (the outline comes from the base `input:focus` rule).
  assert.equal(input.attributes['aria-label'], 'Search everything');
  assert.ok(props(input).placeholder);
  assert.ok(!/!outline-none|\boutline-none\b/.test(inputClass));
});

test('search box: the 16 px side padding holds at phone and desktop widths', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../web/src/palette.tsx', import.meta.url), 'utf8');
  // No breakpoint class changes the input's side padding, so one value serves every width.
  const input = source.match(/<input ref=\{input\}[^>]*className="([^"]*)"/)![1];
  assert.ok(!/\b[a-z-]+:!?p[xlr]-/.test(input), 'no width-specific side padding on the input');
  // The base style the `!px-4` overrides is a plain 10 px, and no media rule resizes input side padding.
  assert.match(css, /^input, textarea, select \{[^}]*padding: 7px 10px;/m);
  assert.ok(!/@media[^{]*\{[^}]*input[^}]*padding/.test(css));
});
