// The Features page says it is loading, says when it could not load and offers Try again. It never
// looks like an empty project, or names no component, while one of its lists is missing.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';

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

type Kind = 'feature' | 'part';
const shed = { id: 'shed', title: 'Shed', data: {} };
const water = { id: 'f1', title: 'Water the plants', status: 'Idea', approved: false, data: { part_id: 'shed' } };
const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";

const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
const screen = createElement(MemoryRouter, { initialEntries: ['/p/p1/features'] },
  createElement(ScopeContext.Provider, { value: scope },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) },
      createElement(Route, { path: '/p/p1/features', element: createElement(FeaturesPage) })))));

/** Opens the page. A list in `broken` cannot be fetched while it is in `failing`; a list in `missing` has not arrived. */
async function open(t: TestContext, { broken = [] as Kind[], missing = [] as Kind[], features = [water] } = {}) {
  const failing = new Set<Kind>(broken);
  const asked: Kind[] = [];
  const page = await draw(t, screen, (url) => {
    const kind = new URLSearchParams(url.split('?')[1]).get('kind') as Kind;
    asked.push(kind);
    if (failing.has(kind)) throw new TypeError('fetch failed'); // what a lost connection looks like
    return missing.includes(kind) ? null : { feature: features, part: [shed] }[kind]; // null leaves the page without that list
  });
  const withRole = (role: string) => page.all().filter((n) => n.attributes.role === role);
  const press = async (label: string) => {
    const button: any = page.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
    assert.ok(button, `there is a ${label} button`);
    await act(async () => button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!].onClick({}));
    await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  };
  return { asked, failing, withRole, press, text: () => page.textContent };
}

for (const kind of ['feature', 'part'] as Kind[]) {
  test(`features load state: without the ${kind} list it only says Loading…`, async (t) => {
    const view = await open(t, { missing: [kind] });
    assert.deepEqual(view.withRole('status').map((n) => n.textContent), ['Loading…']);
    assert.equal(view.text(), 'Loading…');
  });

  test(`features load state: a failed ${kind} list says why, and Try again asks for both lists and shows the page`, async (t) => {
    const view = await open(t, { broken: [kind] });
    assert.deepEqual(view.withRole('alert').map((n) => n.textContent), [`${OFFLINE}Try again`]);
    assert.equal(view.text(), `${OFFLINE}Try again`, 'no empty message, search or half a list');
    view.failing.clear();
    view.asked.length = 0;
    await view.press('Try again');
    assert.deepEqual([...view.asked].sort(), ['feature', 'part']);
    assert.equal(view.withRole('alert').length, 0);
    assert.match(view.text(), /Water the plants.*Shed · Priority: Not set/);
  });
}

test('features load state: Try again that fails again still offers Try again', async (t) => {
  const view = await open(t, { broken: ['feature'] });
  await view.press('Try again');
  assert.equal(view.text(), `${OFFLINE}Try again`);
});

test('features load state: a project with no features is told so only once the lists have arrived', async (t) => {
  const view = await open(t, { features: [] });
  assert.match(view.text(), /No features yet\./);
  assert.equal(view.withRole('alert').length, 0);
});

test('features load state: the page uses the same one-line guard as the other pages, after its hooks', () => {
  const source = readFileSync(new URL('../web/src/features.tsx', import.meta.url), 'utf8');
  const file = ts.createSourceFile('features.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const body = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'FeaturesPage')!.getText();
  const line = body.split('\n').find((l) => l.includes('<LoadState'))!;
  assert.match(line, /^ {2}if \(!feats\.data \|\| !parts\.data\) return <LoadState error=\{feats\.error \?\? parts\.error\} onRetry=\{.*feats, parts.*\} \/>;$/);
  assert.doesNotMatch(body.slice(body.indexOf(line)), /^ {2}(const .*= )?use[A-Z]\w*\(/m);
});
