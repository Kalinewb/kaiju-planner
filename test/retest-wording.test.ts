// A fix waiting for a retest may be checked by anyone who has tried it (an AI team with an admin token too),
// so neither screen may say that only you can verify it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { FunctionComponent } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

/** The words on a screen of a project that has one fix waiting for a retest. */
async function words(t: TestContext, file: string, name: string) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const issue = store.create({ kind: 'issue', project_id: project.id, data: { name: 'Crash on start' } });
  store.setStatus(issue.id, 'Fixed (needs retest)');
  const screen: FunctionComponent = (await import(file))[name];
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(screen) })))),
  (url) => (url.includes('/attention') ? store.attention(project.id) : []));
  return box.textContent;
}

for (const [label, file, name] of [['Needs you', '../web/src/needs.tsx', 'NeedsYou'], ['Issues', '../web/src/issues.tsx', 'IssuesPage']]) {
  test(`${label}: a fix is not checked yet, anyone who tried it can sign it off, and nothing else waits`, async (t) => {
    const text = await words(t, file, name);
    assert.match(text, /not checked yet/);
    assert.match(text, /Anyone who has tried it can set .{0,20}to Verified if it works now, or back to Open if it does not\./);
    assert.match(text, /Nothing else waits on this\./);
    assert.doesNotMatch(text, /only you (can )?(verify|sign)/i);
  });
}

test('README: it no longer says that only you sign off a fix', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /only you (can )?(verify|sign)/i);
  assert.match(readme, /Checking a fix:.*not checked yet, and nothing else waits on it/);
  // A manager token may reopen an issue; only Verified (and Won't fix) are refused for it.
  assert.match(readme, /needs an \*admin\* or \*full\* token to set \*Verified\*; a \*manager\* token can set it back to \*Open\*/);
});
