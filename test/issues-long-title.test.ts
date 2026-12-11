// A web address has no spaces, so on a narrow phone it would run out of the right side of the Issues list. The test page
// cannot measure layout, so this checks that the drawn title has what lets such a string wrap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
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

const address = `https://example.com/${'averylongpathwithoutanybreaks'.repeat(8)}`;
const classes = (n: FakeNode) => (n.attributes.class ?? '').split(/\s+/);

test('issues list: a long title wraps inside its card', async (t) => {
  const rows = [{ issue: { id: 'i1', kind: 'issue', title: address, status: 'Open', approved: null, data: {} }, where: '', comment_count: 0 }];
  const file: string = '../web/src/issues.tsx';
  const { IssuesPage } = await import(file);
  const frame = createElement(Outlet, { context: { project: { id: 'p1' } } });
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: createElement(IssuesPage) }] }]);
  const box = await draw(t, createElement(RouterProvider, { router }), (url) => (url.includes('/issues') ? rows : []));

  // React may put a lone string straight on its element instead of in a text node.
  const title = box.all().find((n) => n.nodeType === 1 && (n.childNodes.length ? n.childNodes.some((c) => c.nodeType === 3 && c.nodeValue === address) : n.nodeValue === address));
  assert.ok(title, 'the title is in the list');
  assert.ok(classes(title).includes('break-words'), 'the title can break a long word');
  // An item of a flex row is as wide as its longest word unless told it may be narrower.
  assert.ok(classes(title).includes('min-w-0'), 'the title can shrink');
  const row = title.parentNode!;
  assert.ok(classes(row).includes('flex'), 'the title sits in a flex row');
  assert.ok(classes(row).includes('min-w-0'), 'the row can shrink');
});
