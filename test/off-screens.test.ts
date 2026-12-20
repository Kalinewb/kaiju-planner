import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const chatPage: string = '../web/src/chat.tsx';
const teamPage: string = '../web/src/team.tsx';
const { ChatOff } = await import(chatPage);
const { TeamOff } = await import(teamPage);

const draw = (c: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(c as never)));
const pages: [string, string, unknown][] = [['Chat', 'Chat is turned off.', ChatOff], ['AI team', 'The AI team page is turned off.', TeamOff]];

test('both turned-off screens open with the same Card', () => {
  const outer = pages.map(([, , c]) => /^<div class="([^"]*)"/.exec(draw(c))?.[1]);
  assert.match(outer[0] ?? '', /rounded-xl border border-line bg-panel p-4/);
  assert.equal(outer[0], outer[1]);
});

test('both turned-off screens keep their own words and have a primary Open Settings button', () => {
  for (const [name, words, c] of pages) {
    const html = draw(c);
    assert.ok(html.includes(words), `${name}: ${words}`);
    const link = /<a ([^>]*)>Open Settings<\/a>/.exec(html)?.[1] ?? '';
    assert.match(link, /href="\/settings"/, name);
    assert.match(link, /min-h-11/, name);
    assert.match(link, /bg-accent/, name);
    assert.match(link, /text-accent-fg/, name);
  }
});

test('neither turned-off screen uses the dashed empty box or an underlined link', () => {
  for (const [name, , c] of pages) {
    const html = draw(c);
    assert.doesNotMatch(html, /border-dashed/, name);
    assert.doesNotMatch(html, /underline/, name);
  }
});
