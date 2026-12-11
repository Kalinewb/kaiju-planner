// "No component" is called the same thing everywhere: "The whole project".
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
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

const load = async (file: string) => import(file);

/** The words of the empty choice in each "points to" box of a new record's form. */
async function emptyChoices(t: TestContext, kind: string): Promise<Record<string, string>> {
  const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
  const router = createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { kind, projectId: 'p1', onSaved: () => {} }) }]);
  const box: any = await draw(t, createElement(RouterProvider, { router }), () => []);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  return Object.fromEntries(box.all().filter((n: any) => n.nodeName === 'SELECT')
    .map((n: any) => [props(n).id.slice(2), n.all().find((o: any) => o.nodeName === 'OPTION')])
    .filter(([key]: [string]) => key.endsWith('_id'))
    .map(([key, option]: [string, any]) => [key, option.textContent]));
}

test('a task form says The whole project for its component, and None for its feature and phase', async (t) => {
  assert.deepEqual(await emptyChoices(t, 'task'), { feature_id: 'None', phase_id: 'None', part_id: 'The whole project' });
});

test('a component form says The top level for Lives inside', async (t) => {
  assert.deepEqual(await emptyChoices(t, 'part'), { parent_id: 'The top level' });
});

test('the old words for "no component" are gone from the web app', () => {
  const dir = new URL('../web/src/', import.meta.url);
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))) {
    assert.doesNotMatch(readFileSync(new URL(file, dir), 'utf8'), /— none —|— not sure yet —|No component set/, file);
  }
});
