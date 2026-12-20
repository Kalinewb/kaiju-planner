// The read view of a feature that is not approved: it says "press Approve when the text below is right" only when
// there is text below. With nothing written it says so and points to Edit. Drawn into a fake page.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { ComponentType } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { Entity } from '../shared/schema.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const feature = (data: Record<string, string>): Entity => ({
  id: 'f1', project_id: 'p1', kind: 'feature', status: 'Idea', title: data.name ?? '', data, prov: {}, flags: {},
  approved: null, approved_at: null, created_at: '2026-03-04T10:30:00.000Z', updated_at: '2026-03-04T10:30:00.000Z',
});

async function readPage(t: TestContext, entity: Entity) {
  const { ReadView } = await import('../web/src/read-view.tsx' as string) as { ReadView: ComponentType<Record<string, unknown>> };
  const router = createMemoryRouter([{ path: '/', element: createElement(ReadView, { entity, openIssues: 0, onChanged() {} }) }]);
  const box = await draw(t, createElement(RouterProvider, { router }), () => ({}));
  return box.textContent;
}

test('a feature with no written text does not ask to approve the text below', async (t) => {
  const text = await readPage(t, feature({ name: 'Login' }));
  assert.ok(!text.includes('text below'), text);
  assert.match(text, /Not approved yet\. Nothing is written yet\. Press Edit to write it\./);
});

test('a feature with only blank text counts as nothing written', async (t) => {
  const text = await readPage(t, feature({ name: 'Login', description: '   ' }));
  assert.ok(!text.includes('text below'), text);
  assert.ok(text.includes('Nothing is written yet'), text);
});

test('a feature with text keeps the wording', async (t) => {
  const text = await readPage(t, feature({ name: 'Login', description: 'People sign in with a password.' }));
  assert.ok(text.includes('Not approved yet. Press Approve when the text below is right.'), text);
  assert.ok(!text.includes('Nothing is written yet'), text);
});
