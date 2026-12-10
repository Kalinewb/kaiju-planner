// On a feature's page a long task name wraps inside the Tasks card, and its status badge stays whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const featuresFile: string = '../web/src/features.tsx';
const scopeFile: string = '../web/src/scope.tsx';
const { FeatureDetail } = await import(featuresFile);
const { ScopeContext } = await import(scopeFile);

const long = 'Check-the-water-level-in-every-barrel-behind-the-shed-before-the-pump-starts';
const feature = { id: 'f1', kind: 'feature', title: 'Water the plants', status: 'Idea', approved: true, updated_at: '2026-01-01', data: {}, flags: {} };
const task = { id: 't1', kind: 'task', title: long, status: 'In progress', data: { feature_id: 'f1' } };

const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
// The read page, so the Tasks card is drawn without the edit form around it.
const screen = createElement(MemoryRouter, { initialEntries: ['/p/p1/features/f1'] },
  createElement(ScopeContext.Provider, { value: scope },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) },
      createElement(Route, { path: '/p/p1/features/:fid', element: createElement(FeatureDetail) })))));

test('feature page: a long task name wraps and its status badge stays whole', async (t) => {
  const page = await draw(t, screen, (url) => {
    if (url.includes('experimental')) return { read_first: true };
    if (url.includes('/links')) return [];
    if (url.includes('kind=task')) return [task];
    if (url.includes('kind=')) return [];
    return { entity: feature, revisions: [] };
  });
  const row = page.all().find((n: FakeNode) => n.nodeName === 'LI' && n.textContent.includes(long));
  assert.ok(row, 'the task is listed');
  const [name, badge] = row.childNodes.map((n) => ({ text: n.textContent, classes: (n.attributes.class ?? '').split(' ') }));
  assert.equal(name.text, long);
  // min-w-0 lets the name give up room; wrap-anywhere also breaks a name with no spaces, so it cannot widen the card.
  for (const c of ['min-w-0', 'wrap-anywhere']) assert.ok(name.classes.includes(c), `the name has ${c}`);
  assert.equal(badge.text, 'In progress');
  assert.ok(badge.classes.includes('whitespace-nowrap'), 'the badge stays on one line');
});
