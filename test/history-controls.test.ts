// The Change history controls on screen: the search box, the "Show which changes" list and "Show everything".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import type { HistoryItem } from '../web/src/api.ts';
import { draw, FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const list: string = '../web/src/history-list.tsx';
const { HistoryList } = await import(list);

const item = (id: string, action: string, kind: string, summary: string, hour: number): HistoryItem =>
  ({ id, project_id: 'p1', entity_id: id, kind, action, summary, actor: 'You', via: null, at: new Date(2026, 2, 10, hour).toISOString() });
const RECIPES = 'Created feature "Recipes"';
const LOGIN = 'Edited task "Login"';
const SHOPPING = 'Edited feature "Shopping list"';
const DATABASE = 'You approved decision "Database for login"';
const ALL = [RECIPES, LOGIN, SHOPPING, DATABASE];
const items = [
  item('a', 'created', 'feature', RECIPES, 15), item('b', 'edited', 'task', LOGIN, 14),
  item('c', 'edited', 'feature', SHOPPING, 13), item('d', 'approved', 'decision', DATABASE, 12),
];

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

async function setup(t: test.TestContext) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(HistoryList, { items, entities: [] })), () => ({}));
  const named = (label: string) => box.all().find((n) => n.attributes['aria-label'] === label)!;
  const search = () => named('Search the history');
  const which = () => named('Show which changes');
  const button = () => box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Show everything');
  const change = (node: FakeNode, value: string) => act(async () => props(node).onChange({ target: { value } }));
  return {
    box, button,
    shown: () => box.all().filter((n) => n.nodeName === 'LI').map((n) => n.childNodes[0].textContent),
    type: (words: string) => change(search(), words),
    choose: (label: string) => {
      const option = which().options.find((o) => o.textContent === label);
      assert.ok(option, `no choice "${label}" on screen`);
      return change(which(), option.attributes.value);
    },
    press: () => act(async () => props(button()).onClick({})),
    values: () => [props(search()).value, props(which()).value],
  };
}

test('history controls: typing in the search box keeps only matching entries', async (t) => {
  const page = await setup(t);
  assert.deepEqual(page.shown(), ALL);
  await page.type('login');
  assert.deepEqual(page.shown(), [LOGIN, DATABASE]);
  await page.type('');
  assert.deepEqual(page.shown(), ALL);
});

test('history controls: choosing from the list keeps only that kind of change', async (t) => {
  const page = await setup(t);
  await page.choose('Edited');
  assert.deepEqual(page.shown(), [LOGIN, SHOPPING]);
  await page.choose('Approved');
  assert.deepEqual(page.shown(), [DATABASE]);
  await page.choose('Everything');
  assert.deepEqual(page.shown(), ALL);
});

test('history controls: the search box and the list combine', async (t) => {
  const page = await setup(t);
  await page.type('login');
  await page.choose('Edited');
  assert.deepEqual(page.shown(), [LOGIN]);
});

test('history controls: when nothing matches, "Show everything" empties both and brings every entry back', async (t) => {
  const page = await setup(t);
  assert.equal(page.button(), undefined);
  await page.type('recipes');
  await page.choose('Edited');
  assert.deepEqual(page.shown(), []);
  assert.ok(page.box.textContent.includes('Nothing matches. Try other words, or show everything again.'));
  assert.ok(page.button());
  assert.deepEqual(page.values(), ['recipes', 'edited']);
  await page.press();
  assert.deepEqual(page.values(), ['', '']);
  assert.deepEqual(page.shown(), ALL);
  assert.equal(page.button(), undefined);
  assert.ok(!page.box.textContent.includes('Nothing matches'));
});
