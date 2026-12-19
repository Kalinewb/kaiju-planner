// The Issues state filters are plain toggle buttons in a labelled group (not tabs without panels), and a row's
// comment count is spoken as words ("2 comments") with the emoji hidden from screen readers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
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

const issuesFile: string = '../web/src/issues.tsx';
const { IssuesPage } = await import(issuesFile);

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const issue = (name: string, status: string, comments = 0) => ({ issue: { id: name, title: name, status, data: { severity: 'High' } }, where: '', comment_count: comments });

async function open(t: TestContext, rows: ReturnType<typeof issue>[]) {
  const screen = createElement(MemoryRouter, { initialEntries: ['/issues'] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p' } } }) },
      createElement(Route, { path: '/issues', element: createElement(IssuesPage) }))));
  const box = await draw(t, screen, (url) => (url.includes('/issues') ? rows : []));
  const all = () => box.all();
  const button = (text: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(text))!;
  return { all, button, press: (text: string) => act(async () => props(button(text)).onClick()) };
}

test('the state filters are toggle buttons in a labelled group, with no tab roles', async (t) => {
  const page = await open(t, [issue('A', 'Open'), issue('B', 'Verified')]);
  const names = ['Open', 'Needs retest', 'Closed', 'All'];
  const group = page.button('Open').parentNode!;
  assert.equal(group.attributes.role, 'group');
  assert.ok(group.attributes['aria-label'], 'the group has a label');
  for (const n of names) {
    const b = page.button(n);
    assert.equal(b.parentNode, group);
    assert.notEqual(b.attributes.role, 'tab');
    assert.equal(b.attributes['aria-selected'], undefined);
    assert.match(b.textContent, /\d+$/, `${n} still shows its count`);
  }
  assert.ok(!page.all().some((n) => n.attributes.role === 'tab' || n.attributes.role === 'tablist'));
});

test('exactly the chosen filter is pressed', async (t) => {
  const page = await open(t, [issue('A', 'Open'), issue('B', 'Verified')]);
  const pressed = () => ['Open', 'Needs retest', 'Closed', 'All'].filter((n) => props(page.button(n))['aria-pressed'] === true);
  assert.deepEqual(pressed(), ['Open']);
  await page.press('Closed');
  assert.deepEqual(pressed(), ['Closed']);
  await page.press('All');
  assert.deepEqual(pressed(), ['All']);
});

test('a comment count is spoken as words and the emoji is hidden', async (t) => {
  const page = await open(t, [issue('A', 'Open', 2), issue('B', 'Open', 1), issue('C', 'Open', 0)]);
  const spoken = page.all().filter((n) => n.attributes.class?.includes('sr-only') && /comment/.test(n.textContent)).map((n) => n.textContent);
  assert.deepEqual(spoken.sort(), ['1 comment', '2 comments']);
  const emoji = page.all().filter((n) => n.textContent.includes('💬') && n.attributes['aria-hidden'] === 'true');
  assert.equal(emoji.length, 2);
});
