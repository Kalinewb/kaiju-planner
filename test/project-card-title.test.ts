// A long word or web address in a title has no spaces, so on a 360 px phone it would push the status badge off its card.
// The test page cannot measure layout, so this checks that the drawn cards have what lets the title break and keeps the badge whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { ReactElement } from 'react';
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

const title = `https://example.com/${'averylongpathwithoutanybreaks'.repeat(8)}`;
const classes = (n: FakeNode) => (n.attributes.class ?? '').split(/\s+/);

/** The title and the badge beside it on the one card drawn. */
function check(box: FakeNode, status: string) {
  const elements = box.all().filter((n) => n.nodeType === 1);
  const holds = (n: FakeNode, text: string) => n.childNodes.length
    ? n.childNodes.some((c) => c.nodeType === 3 && c.textContent === text)
    : n.nodeValue === text;
  const heading = elements.find((n) => holds(n, title));
  assert.ok(heading, 'the title is on the card');
  assert.ok(classes(heading).includes('min-w-0'), 'the title may be narrower than its longest word');
  // break-words is not enough: it does not narrow the column of the grid the card sits in.
  assert.ok(classes(heading).includes('wrap-anywhere'), 'the title breaks anywhere');
  const badge = heading.parentNode!.childNodes.find((n) => n !== heading)!;
  assert.ok(badge.textContent.includes(status) || badge.nodeValue.includes(status), 'the badge is beside the title');
  assert.ok(classes(badge).includes('shrink-0'), 'the badge stays whole');
}

async function render(t: Parameters<typeof draw>[0], screen: ReactElement, list: unknown[] = []) {
  const frame = createElement(Outlet, { context: { project: { id: 'p1' } } });
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: screen }] }]);
  return draw(t, createElement(RouterProvider, { router }), (url) => (url.includes('kind=part') || url.includes('kind=feature') || url.includes('kind=phase') ? [] : list));
}

test('project card: a long title breaks and leaves the status badge on the card', async (t) => {
  const file: string = '../web/src/overview.tsx';
  const { ProjectCard } = await import(file);
  const p = { id: 'p1', kind: 'project', title, status: 'Planned', approved: null, data: {} };
  const s = { features: 0, featuresCompleted: 0, featuresAwaitingApproval: 0, issuesOpen: 0 };
  const box = await render(t, createElement(ProjectCard, { p, s }));
  check(box, 'Planned');
  // The card is an item of the project grid, so it must be allowed to be as narrow as the screen.
  const link = box.all().find((n) => n.nodeName.toLowerCase() === 'a');
  assert.ok(link && classes(link).includes('min-w-0'), 'the card can shrink inside the grid');
});

for (const [kind, name] of [['decision', 'Decisions'], ['doc', 'Documentation'], ['debt', 'Technical debt']]) {
  test(`${name}: a long title breaks and leaves the status badge on the card`, async (t) => {
    const file: string = '../web/src/pages-misc.tsx';
    const { Collection } = await import(file);
    const item = { id: 'i1', kind, title, status: 'Draft', approved: null, data: { section: 'General' } };
    check(await render(t, createElement(Collection, { kind }), [item]), 'Draft');
  });
}
