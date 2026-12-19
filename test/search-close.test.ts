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

test('Search has a visible Close button, at least 44 px, that closes it', async (t) => {
  let closed = 0;
  const box = await draw(t, createElement(MemoryRouter, null, createElement(CommandPalette, { open: true, onClose: () => { closed++; } })), () => []);
  const buttons = box.all().filter((n) => n.nodeName === 'BUTTON' && n.textContent === 'Close');
  assert.equal(buttons.length, 1, 'one Close button is on screen');
  const close: any = buttons[0];
  const classes: string[] = props(close).className.split(/\s+/);
  assert.ok(classes.includes('min-h-11'), 'it is at least 44 px tall');
  assert.ok(classes.includes('min-w-11'), 'and at least 44 px wide');
  assert.notEqual(props(close).tabIndex, -1, 'the keyboard can reach it');
  assert.equal(props(close).type, 'button');
  const input: any = box.all().find((n) => n.nodeName === 'INPUT')!;
  assert.equal(close.parentNode, input.parentNode, 'it sits beside the search box');
  assert.equal(closed, 0);
  await act(async () => props(close).onClick({ stopPropagation() {} }));
  assert.equal(closed, 1, 'tapping it closes Search');
});
