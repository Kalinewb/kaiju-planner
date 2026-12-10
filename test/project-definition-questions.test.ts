// Project definition: with 2 answers, the count is out of the guided questions, and the help is true of every empty box.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { KINDS } from '../shared/schema.ts';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/pages-projects.tsx';

test('Project definition with 2 answers says 2 of 7, and every empty box says Not answered yet', async (t) => {
  const data: Record<string, string> = { name: 'Garden app', description: 'Plan the beds' };
  const project = { id: 'p1', project_id: null, kind: 'project', title: data.name, status: 'Idea', data, flags: {}, prov: {}, approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' };
  // The fake page must be there before React DOM is loaded, so the screen is imported first and routed after.
  let Screen: () => any = () => null;
  const router = createMemoryRouter([{ path: '/', element: createElement(Outlet, { context: { project, reload() {} } }), children: [{ index: true, element: createElement(() => Screen()) }] }]);
  t.after(() => router.dispose());
  const { Definition } = await import(file);
  Screen = () => createElement(Definition);
  const box = await draw(t, createElement(RouterProvider, { router }), () => []);

  assert.ok(box.textContent.includes('2 of 7 questions answered.'), box.textContent);
  assert.ok(box.textContent.includes("An empty box says 'Not answered yet'."), box.textContent);
  for (const f of KINDS.project.fields.filter((x) => !data[x.key])) {
    const input: any = box.all().find((n) => n.attributes.id === `f-${f.key}`);
    assert.ok(input, `no box for ${f.label}`);
    const props = input[Object.keys(input).find((k) => k.startsWith('__reactProps'))!];
    assert.equal(props.placeholder, 'Not answered yet', f.label);
    assert.equal(props.value, '', f.label);
  }
});
