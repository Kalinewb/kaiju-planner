// A Structure tree row on a phone: the status dot, the type tag, the name and the counts all start at the same left edge.
// The fold arrow (44 px wide on a touch screen) stands alone on the left and everything else sits in one block beside it,
// so a line that wraps starts under the dot and not under the arrow. Drawn into a fake page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { ComponentType } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw, FakeNode } from './fake-page.ts';
import type { Entity } from '../shared/schema.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const part = (id: string, name: string): Entity => ({
  id, project_id: 'p1', kind: 'part', status: 'In progress', title: name, data: { name, type: 'Plugin' }, prov: {}, flags: {},
  approved: null, approved_at: null, created_at: '2026-03-04T10:30:00.000Z', updated_at: '2026-03-04T10:30:00.000Z',
});

/** Draws one row. `leaf` rows have nothing inside, so their fold arrow is invisible but still takes its room. */
async function drawRow(t: import('node:test').TestContext, leaf: boolean, depth = 0) {
  const { Row } = await import('../web/src/structure.tsx' as string) as { Row: ComponentType<Record<string, unknown>> };
  const node = { part: part('a', 'A very long name that is sure to wrap onto a second line on a small phone'), depth, children: leaf ? [] : [{ part: part('b', 'Inside'), depth: depth + 1, children: [] }] };
  const stats = { features: 3, featuresCompleted: 1, tasksOpen: 2, tasksTotal: 4, tasksDone: 2 };
  const props = { n: node, stats, drafts: 0, toggle() {}, collapsed: false, onAdd() {}, onEdit() {}, onMove() {}, base: '/p/p1', dnd: { start() {}, drop() {}, end() {} } };
  const router = createMemoryRouter([{ path: '/', element: createElement(Row, props) }]);
  const box = await draw(t, createElement(RouterProvider, { router }), () => ({}));
  const classes = (n: FakeNode) => (n.attributes.class ?? '').split(/\s+/);
  const row = box.all().find((n) => n.nodeName === 'DIV' && classes(n).includes('border-b'))!;
  assert.ok(row, `no row on screen: ${box.textContent}`);
  const fold = row.childNodes.find((n) => n.nodeName === 'BUTTON' && /^(Expand|Collapse) /.test(n.attributes['aria-label'] ?? ''))!;
  assert.ok(fold, 'the fold arrow is the first thing in the row');
  const block = row.childNodes.find((n) => n !== fold)!;
  return { row, fold, block, classes };
}

test('the fold arrow stands alone; the dot, type tag, name and counts share one block beside it', async (t) => {
  const { row, fold, block } = await drawRow(t, true);
  assert.deepEqual(row.childNodes, [fold, block], 'the row holds only the arrow and the block');
  const dot = block.all().find((n) => n.attributes.role === 'img')!;
  const name = block.all().find((n) => n.nodeName === 'A')!;
  assert.ok(dot, 'the status dot is in the block');
  assert.ok(name && name.textContent.startsWith('A very long name'), 'the name is in the block');
  assert.match(block.textContent, /Plugin/, 'the type tag is in the block');
  assert.match(block.textContent, /3 features · 2 open tasks/, 'the counts are in the block');
  assert.ok(!fold.all().includes(dot) && !fold.all().includes(name), 'nothing but the arrow is in the arrow');
});

test('the block wraps inside itself and takes the rest of the row, so a wrapped line starts under the dot', async (t) => {
  const { row, block, classes } = await drawRow(t, true);
  for (const c of ['flex', 'flex-wrap', 'flex-1', 'min-w-0', 'items-center', 'gap-2']) assert.ok(classes(block).includes(c), `the block has ${c}`);
  // The dot and the type tag come first in the block, with no spacer in front of them, so they start where the name's line starts.
  const first = block.childNodes.slice(0, 2);
  assert.equal(first[0]!.all().some((n) => n.attributes.role === 'img'), true, 'the dot is first');
  assert.match(first[1]!.textContent, /Plugin/, 'the type tag is second');
  assert.ok(!classes(first[0]!).some((c) => /^(ml|mx|pl|px|w|min-w)-/.test(c)), 'no left margin, padding or width in front of the dot');
  // The row itself still wraps, never grows wider than its card, and keeps its depth indent as before.
  for (const c of ['flex', 'flex-wrap', 'min-w-0', 'items-center', 'gap-2']) assert.ok(classes(row).includes(c), `the row has ${c}`);
});

test('the touch sizes and the wide layout are as before', async (t) => {
  const { fold, block, classes } = await drawRow(t, false);
  // The arrow keeps its 44 px width on a touch screen, and is invisible only when there is nothing inside.
  for (const c of ['h-6', 'w-6', 'shrink-0', 'pointer-coarse:min-w-11']) assert.ok(classes(fold).includes(c), `the arrow has ${c}`);
  assert.ok(!classes(fold).includes('invisible'), 'a row with something inside shows its arrow');
  const links = block.all().filter((n) => n.nodeName === 'A');
  assert.ok(links.every((n) => classes(n).includes('tap-link')), 'the name keeps its tap-link size');
  // The actions stay pushed to the right end, and the progress bar still shows only from sm up.
  const actions = block.childNodes.find((n) => classes(n).includes('ml-auto'))!;
  assert.ok(actions, 'the actions block is pushed right with ml-auto');
  assert.ok(actions.all().some((n) => classes(n).includes('hidden') && classes(n).includes('sm:block')), 'the progress bar is hidden below sm');
  assert.ok(actions.all().some((n) => n.attributes['aria-haspopup'] === 'menu'), 'the Actions menu button is in the actions block');
});

test('a row with nothing inside keeps its invisible arrow, so every row lines up', async (t) => {
  const { fold, classes } = await drawRow(t, true);
  assert.ok(classes(fold).includes('invisible'));
  assert.ok(classes(fold).includes('pointer-coarse:min-w-11'));
});
