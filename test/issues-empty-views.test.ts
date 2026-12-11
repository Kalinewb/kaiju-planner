// An empty Issues list says why it is empty: a search or severity that matches nothing (with a way out),
// a tab with nothing in it (with what the other tabs hold), or a project with no issues at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { draw, FakeNode } from './fake-page.ts';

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
const issue = (name: string, status: string, severity = 'High') => ({ issue: { id: name, title: name, status, data: { severity } }, where: '', comment_count: 0 });

/** Draws the Issues page for a project holding these issues. */
async function open(t: TestContext, rows: ReturnType<typeof issue>[]) {
  const screen = createElement(MemoryRouter, { initialEntries: ['/issues'] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p' } } }) },
      createElement(Route, { path: '/issues', element: createElement(IssuesPage) }))));
  const box = await draw(t, screen, (url) => (url.includes('/issues') ? rows : []));
  const find = (ok: (n: FakeNode) => boolean) => box.all().find(ok);
  const button = (text: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(text));
  const field = (label: string) => find((n) => n.attributes['aria-label'] === label)!;
  return {
    text: () => box.textContent,
    button, field,
    listed: () => box.all().filter((n) => n.nodeName === 'LI').length,
    press: (text: string) => act(async () => props(button(text)).onClick()),
    choose: (label: string, value: string) => act(async () => props(field(label)).onChange({ target: { value } })),
  };
}

test('a search or severity that matches nothing says so, and Clear filters brings the issues back', async (t) => {
  const page = await open(t, [issue('Door sticks', 'Open'), issue('Roof leaks', 'Open', 'Low'), issue('Old crack', 'Verified')]);
  for (const [label, value] of [['Search issues', 'window'], ['Severity', 'Blocker']]) {
    await page.choose(label, value);
    assert.equal(page.listed(), 0);
    assert.match(page.text(), /No issues match these filters\./);
    assert.match(props(page.button('Clear filters')).className, /\bmin-h-11\b/);
    await page.press('Clear filters');
    assert.equal(page.listed(), 2);
    assert.equal(props(page.field('Search issues')).value, '');
    assert.equal(props(page.field('Severity')).value, '');
    assert.equal(page.button('Clear filters'), undefined);
  }
});

test('Clear filters stays on the chosen tab', async (t) => {
  const page = await open(t, [issue('Door sticks', 'Open'), issue('Old crack', 'Verified')]);
  await page.press('Closed');
  await page.choose('Search issues', 'door');
  await page.press('Clear filters');
  assert.equal(props(page.button('Closed'))['aria-selected'], true);
  assert.equal(page.listed(), 1);
});

test('an empty tab says what is empty and what the other tabs hold', async (t) => {
  const page = await open(t, [issue('A', 'Verified'), issue('B', "Won't fix"), issue('C', 'Duplicate')]);
  assert.match(page.text(), /No open issues\.3 are closed\./);
  await page.press('Needs retest');
  assert.match(page.text(), /No issues need a retest\.3 are closed\./);
  assert.equal(page.button('Clear filters'), undefined);
});

test('the counts read right for one issue and for two tabs', async (t) => {
  const page = await open(t, [issue('A', 'Open'), issue('B', 'Fixed (needs retest)')]);
  await page.press('Closed');
  assert.match(page.text(), /No closed issues\.1 is open and 1 needs a retest\./);
});

test('a project with no issues still invites a report', async (t) => {
  const page = await open(t, []);
  assert.match(page.text(), /No issues yet\. Report one when you find something wrong\./);
});

test('the severity filter calls the unset severity No severity and still filters on Not set', async (t) => {
  const page = await open(t, [issue('Window fogs', 'Open', 'Not set'), issue('Door sticks', 'Open')]);
  const option = page.field('Severity').options.find((o) => o.textContent === 'No severity')!;
  assert.equal(props(option).value, 'Not set');
  assert.equal(page.field('Severity').options.some((o) => o.textContent === 'Not set'), false);
  await page.choose('Severity', 'Not set');
  assert.equal(page.listed(), 1);
});
