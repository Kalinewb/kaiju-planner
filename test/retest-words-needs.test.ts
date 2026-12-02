// Anyone who has tried a fix may check it, so Needs you must not call a fix "your retest".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { registerHooks } from 'node:module';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

test('the attention row says the fix is not checked yet, and the answer keeps its shape', () => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const issue = store.create({ kind: 'issue', project_id: project.id, data: { name: 'Crash on start' } });
  store.setStatus(issue.id, 'Fixed (needs retest)');
  const a = store.attention(project.id);
  assert.equal(a.retest.length, 1);
  assert.equal(a.retest[0].why, 'Marked as fixed, not checked yet');
  assert.deepEqual(Object.keys(a.retest[0]).sort(), ['id', 'kind', 'part_id', 'status', 'title', 'why']);
});

test('Needs you: the empty message and the page help do not say "your retest"', async () => {
  const { RetestList } = await import('../web/src/needs.tsx');
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RetestList, { items: [], to: () => '/', where: () => '' })));
  assert.match(html, /No fixes are waiting to be checked\./);
  assert.doesNotMatch(html, /your retest/);
  const source = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(source, /Fixes waiting to be checked are listed last\./);
  assert.doesNotMatch(source, /your retest/);
  assert.doesNotMatch(readFileSync(new URL('../server/store.ts', import.meta.url), 'utf8'), /your retest/);
});
