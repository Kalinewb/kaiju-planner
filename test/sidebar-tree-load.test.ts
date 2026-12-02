// The sidebar tree says Loading… while the component list is on its way, says when it could not load and
// offers Try again, and only says "No components yet" for a list that came and was empty. The Design and
// Test checklists tabs show no count until their lists have arrived.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { draw, FakeNode } from './fake-page.ts';

// The fake page cannot search itself; the tree only asks for the open row to scroll it into view.
(FakeNode.prototype as any).querySelector = () => null;

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const structureFile: string = '../web/src/structure.tsx';
const { SidebarTree } = await import(structureFile);

const shed = { id: 'shed', title: 'Shed', status: 'Planned', data: {} };
const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";

type Mode = 'ok' | 'missing' | 'broken';
async function openTree(t: TestContext, mode: Mode, list: unknown[] = [shed]) {
  let now: Mode = mode;
  const screen = createElement(MemoryRouter, { initialEntries: ['/p/p1/structure'] },
    createElement(Routes, null, createElement(Route, { path: '*', element: createElement(SidebarTree, { pid: 'p1' }) })));
  const page = await draw(t, screen, () => {
    if (now === 'broken') throw new TypeError('fetch failed');
    return now === 'missing' ? null : list;
  });
  const press = async (label: string) => {
    const button: any = page.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
    assert.ok(button, `there is a ${label} button`);
    await act(async () => button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!].onClick({}));
    await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  };
  return { page, press, fix: () => { now = 'ok'; }, text: () => page.textContent };
}

test('sidebar tree: while the list has not arrived it says Loading…, not that there are no components', async (t) => {
  const v = await openTree(t, 'missing');
  assert.equal(v.text(), 'Loading…');
  assert.deepEqual(v.page.all().filter((n) => n.attributes.role === 'status').map((n) => n.textContent), ['Loading…']);
});

test('sidebar tree: a failed list says why and offers Try again, which brings the tree back', async (t) => {
  const v = await openTree(t, 'broken');
  assert.equal(v.text(), `${OFFLINE}Try again`);
  assert.ok(!v.text().includes('No components yet'));
  v.fix();
  await v.press('Try again');
  assert.equal(v.text().includes('Try again'), false);
  assert.match(v.text(), /Shed/);
});

test('sidebar tree: a list that loaded empty says No components yet', async (t) => {
  const v = await openTree(t, 'ok', []);
  assert.equal(v.text(), 'No components yet');
});

test('sidebar tree: a loaded list shows its components', async (t) => {
  const v = await openTree(t, 'ok');
  assert.match(v.text(), /Shed/);
  assert.ok(!v.text().includes('No components yet') && !v.text().includes('Loading'));
});

test('component tabs: Design and Test checklists show no count until their lists have loaded', () => {
  const src = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
  assert.match(src, /designLoaded: !!\(pages\.data && shots\.data\)/);
  assert.match(src, /qaLoaded: !!qas\.data/);
  assert.match(src, /tab\('\/design', 'Design', d\.designLoaded \?/);
  assert.match(src, /tab\('\/qa', 'Test checklists', d\.qaLoaded \?/);
});
