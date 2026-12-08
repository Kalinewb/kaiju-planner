// A greyed Create or Save button says why: only the name is needed. The real form is drawn by React into just
// enough of a page.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

async function newForm(t: TestContext, kind: string) {
  const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
  const router = createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { kind, projectId: 'p1', onSaved: () => {} }) }]);
  const box: any = await draw(t, createElement(RouterProvider, { router }), () => []);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  return {
    create: () => props(elements().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Create')),
    /** The text of whatever Create says describes it. */
    reason: (id: string | undefined): string | undefined => elements().find((n) => id && props(n)?.id === id)?.textContent,
    text: () => box.textContent as string,
    type: (value: string) => act(async () => props(elements().find((n) => props(n)?.id === 'f-name')).onChange({ target: { value } })),
  };
}

for (const [kind, line] of [
  ['issue', 'Fill in Short title first. Everything else can be left empty.'],
  ['task', 'Fill in Task name first. Everything else can be left empty.'],
  ['part', 'Give it a name first. Everything else can be left empty.'],
  ['doc', 'Give it a title first. Everything else can be left empty.'],
]) {
  test(`a new ${kind} says why Create is greyed out, until a name is typed`, async (t) => {
    const view = await newForm(t, kind);
    assert.equal(view.create().disabled, true);
    assert.equal(view.reason(view.create()['aria-describedby']), line);

    await view.type('   ');
    assert.equal(view.create().disabled, true, 'spaces are not a name');
    assert.equal(view.reason(view.create()['aria-describedby']), line);

    await view.type('Eject leaves monitors off');
    assert.equal(view.create().disabled, false);
    assert.equal(view.create()['aria-describedby'], undefined);
    assert.doesNotMatch(view.text(), /Everything else can be left empty/);
  });
}
