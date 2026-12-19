// The Issues page explains what an issue is once, above the list. The schema's help for the issue kind
// stays as it is: Claude Code reads it through the API and the MCP tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { KINDS } from '../shared/schema.ts';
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

const row = (name: string, status: string) => ({ issue: { id: name, title: name, status, data: { severity: 'High' } }, where: '', comment_count: 0 });

async function paragraphs(t: TestContext, rows: ReturnType<typeof row>[]) {
  const screen = createElement(MemoryRouter, { initialEntries: ['/issues'] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p' } } }) },
      createElement(Route, { path: '/issues', element: createElement(IssuesPage) }))));
  const box = await draw(t, screen, (url) => (url.includes('/issues') ? rows : []));
  return { text: box.textContent, paragraphs: box.all().filter((n) => n.nodeName === 'P').map((n) => n.textContent) };
}

for (const [label, rows] of [['with issues', [row('Door sticks', 'Open'), row('Roof leaks', 'Fixed (needs retest)')]], ['with none', []]] as const) {
  test(`the Issues page ${label} explains what an issue is once`, async (t) => {
    const page = await paragraphs(t, [...rows]);
    const explaining = page.paragraphs.filter((p) => /Something wrong/.test(p));
    assert.equal(explaining.length, 1, explaining.join(' | '));
    assert.ok(!page.text.includes(KINDS.issue.help), 'the schema help is not shown a second time');
    assert.equal(page.text.split('Claude can read these').length - 1, 1);
  });
}

test('the one explanation says what Fixed (needs retest) means and who may verify it', async (t) => {
  const { paragraphs: ps } = await paragraphs(t, [row('Roof leaks', 'Fixed (needs retest)')]);
  const one = ps.find((p) => /Something wrong/.test(p))!;
  assert.match(one, /Fixed \(needs retest\) is not checked yet/);
  assert.match(one, /Anyone who has tried it can set the issue to Verified if it works now, or back to Open if it does not\./);
});

test('the schema keeps its help for the issue kind, which Claude Code reads', () => {
  assert.match(KINDS.issue.help, /Something wrong/);
  assert.match(KINDS.issue.help, /Claude can read these/);
});
