// The Features page search and filters list exactly the features that match them, alone and together,
// and inside a component only that component's features.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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
const { FeaturesPage } = await import(featuresFile);
const { ScopeContext } = await import(scopeFile);

const parts = [{ id: 'shed', title: 'Shed', data: {} }, { id: 'tap', title: 'Tap', data: {} }, { id: 'house', title: 'House', data: {} }];
const feature = (id: string, title: string, description: string, status: string, part_id: string) => ({ id, title, status, approved: false, data: { description, part_id } });
const features = [
  feature('f1', 'Water the Plants', 'Every morning', 'Idea', 'shed'),
  feature('f2', 'Count the seeds', 'Before WATERING them', 'Approved', 'tap'),
  feature('f3', 'Lock the door', 'At night', 'Idea', 'house'),
  feature('f4', 'Feed the cat', 'Fresh water too', 'Approved', 'house'),
  feature('f5', 'Oil the hinges', 'Once a year', 'Approved', 'shed'),
];
const all = features.map((f) => f.title);
const NO_MATCH = 'No features match.';

const wholeProject = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
/** Inside the Shed, which has the Tap inside it. */
const inShed = { ...wholeProject, nodeId: 'shed', includeInside: true, ids: new Set(['shed', 'tap']), base: '/p/p1/c/shed' };

async function open(t: TestContext, scope: object = wholeProject) {
  const page = await draw(t, createElement(MemoryRouter, { initialEntries: ['/p/p1/features'] },
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) },
        createElement(Route, { path: '/p/p1/features', element: createElement(FeaturesPage) }))))),
  (url) => (new URLSearchParams(url.split('?')[1]).get('kind') === 'part' ? parts : features));
  const control = (label: string) => page.all().find((n) => n.attributes['aria-label'] === label);
  const set = async (label: string, value: string) => {
    const node: any = control(label);
    assert.ok(node, `there is a ${label} control`);
    await act(async () => node[Object.keys(node).find((k) => k.startsWith('__reactProps'))!].onChange({ target: { value } }));
  };
  /** The titles in the list, in order. Each row is a link to its feature. */
  const listed = () => page.all()
    .filter((n) => n.nodeName === 'A' && /\/features\/(?!new$)/.test(n.attributes.href))
    .map((row: FakeNode) => row.childNodes[0].childNodes[0].textContent);
  const search = (value: string) => set('Search features', value);
  const status = (value: string) => set('Filter by status', value);
  const component = (value: string) => set('Filter by component', value);
  return { control, listed, search, status, component, text: () => page.textContent };
}

test('features filters: with nothing chosen every feature is listed', async (t) => {
  const view = await open(t);
  assert.deepEqual(view.listed(), all);
});

test('features filters: search matches the name or the description, ignoring capitals', async (t) => {
  const view = await open(t);
  await view.search('wAtEr');
  assert.deepEqual(view.listed(), ['Water the Plants', 'Count the seeds', 'Feed the cat']);
  await view.search('LOCK THE');
  assert.deepEqual(view.listed(), ['Lock the door'], 'name only');
  await view.search('once a');
  assert.deepEqual(view.listed(), ['Oil the hinges'], 'description only');
});

test('features filters: the status filter keeps only that status', async (t) => {
  const view = await open(t);
  await view.status('Idea');
  assert.deepEqual(view.listed(), ['Water the Plants', 'Lock the door']);
  await view.status('Approved');
  assert.deepEqual(view.listed(), ['Count the seeds', 'Feed the cat', 'Oil the hinges']);
});

test('features filters: the component filter keeps only that component', async (t) => {
  const view = await open(t);
  await view.component('house');
  assert.deepEqual(view.listed(), ['Lock the door', 'Feed the cat']);
  await view.component('shed');
  assert.deepEqual(view.listed(), ['Water the Plants', 'Oil the hinges']);
});

test('features filters: search and both filters combine', async (t) => {
  const view = await open(t);
  await view.search('water');
  await view.status('Approved');
  assert.deepEqual(view.listed(), ['Count the seeds', 'Feed the cat']);
  await view.component('house');
  assert.deepEqual(view.listed(), ['Feed the cat']);
});

test('features filters: a choice with no hits says so, not that there are no features yet', async (t) => {
  const view = await open(t);
  const noHits = (what: string) => {
    assert.deepEqual(view.listed(), [], what);
    assert.ok(view.text().includes(NO_MATCH), what);
    assert.doesNotMatch(view.text(), /No features yet/, what);
  };
  await view.search('greenhouse');
  noHits('search');
  await view.search('');
  await view.status('Completed');
  noHits('status');
  await view.status('');
  await view.component('tap');
  await view.status('Idea');
  noHits('component and status');
});

test('features filters: clearing the controls brings every feature back', async (t) => {
  const view = await open(t);
  await view.search('water');
  await view.status('Approved');
  await view.component('house');
  assert.deepEqual(view.listed(), ['Feed the cat']);
  await view.search('');
  await view.status('');
  await view.component('');
  assert.deepEqual(view.listed(), all);
  assert.ok(!view.text().includes(NO_MATCH));
});

test('features filters: inside a component only its features are listed, with no component filter', async (t) => {
  const view = await open(t, inShed);
  assert.deepEqual(view.listed(), ['Water the Plants', 'Count the seeds', 'Oil the hinges']);
  assert.equal(view.control('Filter by component'), undefined);
  assert.ok(view.control('Filter by status'));
  await view.search('water');
  assert.deepEqual(view.listed(), ['Water the Plants', 'Count the seeds']);
});
