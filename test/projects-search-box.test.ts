// The search box on My projects: only from five projects, and a search with no match offers to clear it.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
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
const file: string = '../web/src/pages-projects.tsx';
const { Projects } = await import(file);

const projects = (n: number) => Array.from({ length: n }, (_, i) => ({
  project: { id: `p${i}`, title: `Project ${i}`, status: 'Idea', data: { description: '' } },
  summary: { features: 1, featuresCompleted: 1, featuresInDevelopment: 0, featuresAwaitingApproval: 0, issuesOpen: 0 },
}));

async function screen(t: TestContext, n: number) {
  const page: any = await draw(t, createElement(MemoryRouter, null, createElement(Projects)), () => projects(n));
  const props = (el: any) => el[Object.keys(el).find((k) => k.startsWith('__reactProps'))!];
  const find = (match: (el: any) => boolean) => page.all().find(match);
  return {
    props,
    text: () => page.textContent as string,
    box: () => find((el: any) => el.nodeName === 'INPUT' && el.attributes['aria-label'] === 'Search projects'),
    button: (name: string) => find((el: any) => el.nodeName === 'BUTTON' && el.textContent === name),
  };
}

test('no projects: no search box, only the first step', async (t) => {
  const s = await screen(t, 0);
  assert.match(s.text(), /You have no projects yet/);
  assert.ok(s.button('New project'));
  assert.equal(s.box(), undefined);
});

test('4 projects: no search box', async (t) => {
  const s = await screen(t, 4);
  assert.match(s.text(), /Project 3/);
  assert.equal(s.box(), undefined);
});

test('5 projects: a search with no match says so, and Clear search brings the list back', async (t) => {
  const s = await screen(t, 5);
  assert.ok(s.box());
  await act(async () => s.props(s.box()).onChange({ target: { value: 'zebra' } }));
  assert.match(s.text(), /No projects match “zebra”\./);
  assert.doesNotMatch(s.text(), /Project 0/);
  const clear = s.button('Clear search');
  assert.match(clear.attributes.class, /\bmin-h-11\b/);
  await act(async () => s.props(clear).onClick());
  assert.equal(s.props(s.box()).value, '');
  assert.match(s.text(), /Project 0.*Project 4/);
  assert.doesNotMatch(s.text(), /No projects match/);
});
