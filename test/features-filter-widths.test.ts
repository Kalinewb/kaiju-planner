// The Features page search box and its filter lists share one width rule: each takes the full row on a
// phone, and from the small breakpoint up they sit side by side in equal shares, whether there are two or three.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';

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

const wholeProject = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
const inShed = { ...wholeProject, nodeId: 'shed', includeInside: true, ids: new Set(['shed']), base: '/p/p1/c/shed' };

async function open(t: TestContext, scope: object) {
  const page = await draw(t, createElement(MemoryRouter, { initialEntries: ['/p/p1/features'] },
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) },
        createElement(Route, { path: '/p/p1/features', element: createElement(FeaturesPage) }))))),
  (url) => (new URLSearchParams(url.split('?')[1]).get('kind') === 'part' ? [{ id: 'shed', title: 'Shed', data: {} }] : []));
  const controls = ['Search features', 'Filter by status', 'Filter by component']
    .map((label) => page.all().find((n) => n.attributes['aria-label'] === label))
    .filter((n) => n !== undefined);
  const classes = (n: any) => (n.attributes.class ?? '').split(/\s+/);
  return { controls, classes, row: controls[0].parentNode as any };
}

for (const [name, scope, count] of [['in a whole project', wholeProject, 3], ['inside a component', inShed, 2]] as const) {
  test(`the search box and filters ${name} have one width rule`, async (t) => {
    const { controls, classes, row } = await open(t, scope);
    assert.equal(controls.length, count);
    const rowClasses = classes(row);
    assert.ok(rowClasses.includes('flex-col'), 'stacked below the small breakpoint');
    assert.ok(rowClasses.includes('sm:flex-row'), 'side by side from the small breakpoint');
    assert.ok(!rowClasses.includes('flex-wrap'), 'no control wraps alone onto a second line');
    for (const c of controls) {
      assert.ok(row.childNodes.includes(c), 'every control is in the same row');
      const own = classes(c);
      assert.ok(own.includes('w-full'), 'full width on a phone');
      assert.ok(own.includes('sm:flex-1'), 'an equal share from the small breakpoint');
      assert.ok(own.includes('sm:min-w-0'), 'long text cannot widen one control');
      assert.ok(!own.some((x: string) => /^(sm:)?max-w-/.test(x)), 'no fixed maximum width');
    }
    assert.equal(new Set(controls.map((c) => classes(c).join(' '))).size, 1, 'all controls have the same classes');
  });
}
