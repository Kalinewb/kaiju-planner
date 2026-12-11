// The project card says when the project definition, which Needs you also counts, is waiting for your OK.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const overviewFile: string = '../web/src/overview.tsx';
const { ProjectCard } = await import(overviewFile);

function setup() {
  const store = new Store(openDb(':memory:'));
  const { id } = store.create({ kind: 'project', data: { name: 'Garden' } });
  /** The card's words, as drawn from the planner's own record and summary. */
  const card = () => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ProjectCard, { p: store.get(id), s: store.summary(id) }))).replace(/<[^>]*>/g, '');
  const listed = () => store.attention(id).drafts.some((d) => d.kind === 'project');
  return { store, id, card, listed };
}

test('the card says the project definition needs your OK until it is approved, and again after an edit', () => {
  const { store, id, card, listed } = setup();
  assert.equal(listed(), true);
  assert.match(card(), /The project definition needs your OK/);

  store.approve(id);
  assert.equal(listed(), false);
  assert.doesNotMatch(card(), /project definition/);

  store.update(id, { data: { description: 'A planting calendar' } });
  assert.equal(listed(), true);
  assert.match(card(), /The project definition needs your OK/);
});

test('with features waiting too, the card says the definition is "also" waiting and keeps their number', () => {
  const { store, id, card } = setup();
  store.create({ kind: 'feature', project_id: id, data: { name: 'Seed beds' } });
  assert.match(card(), /1Need your OK.*The project definition also needs your OK/);

  store.approve(id);
  assert.match(card(), /1Need your OK/);
  assert.doesNotMatch(card(), /project definition/);
});
