// A web address has no spaces, so on a narrow phone it would push the Documentation list sideways. The test page cannot
// measure layout, so this checks that the drawn list has what lets such a string wrap, all the way up.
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

test('documentation list: a long web address stays inside the card', async (t) => {
  const pages = [
    { id: 'd1', kind: 'doc', title: address, status: 'Draft', approved: null, data: { section: 'General', body: `See ${address}` } },
  ];
  const file: string = '../web/src/pages-misc.tsx';
  const { Collection } = await import(file);
  const frame = createElement(Outlet, { context: { project: { id: 'p1' } } });
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: createElement(Collection, { kind: 'doc' }) }] }]);
  const box = await draw(t, createElement(RouterProvider, { router }), (url) => (url.includes('kind=doc') ? pages : []));

  const holders = box.all().filter((n) => n.nodeType === 1 && n.childNodes.some((c) => c.nodeType === 3 && c.textContent.includes(address)));
  // React may put a lone string straight on its element instead of in a text node.
  const direct = box.all().filter((n) => n.nodeType === 1 && !n.childNodes.length && n.nodeValue.includes(address));
  const found = [...new Set([...holders, ...direct])];
  assert.equal(found.length, 2, 'the page name and its text are both on the card');

  for (const el of found) {
    const chain: FakeNode[] = [];
    for (let n: FakeNode | null = el; n && n !== box; n = n.parentNode) chain.push(n);
    assert.ok(chain.some((n) => classes(n).some((c) => c === 'wrap-anywhere' || c === 'break-all' || c === 'truncate')), `<${el.nodeName}> lets the address wrap or cuts it off`);
    // An item of a row or grid is as wide as its longest word unless told it may be narrower.
    for (const n of chain) {
      const parent = n.parentNode ? classes(n.parentNode) : [];
      if (parent.includes('flex') || parent.includes('grid')) assert.ok(classes(n).includes('min-w-0'), `<${n.nodeName}> inside a row or grid can shrink`);
    }
  }
});
