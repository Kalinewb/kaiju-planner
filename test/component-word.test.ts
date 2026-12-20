// A component is called a "component" on the Project page and in Settings, never a "part".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode, draw } from './fake-page.ts';
import { PLACE_LINKS } from '../web/src/places.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const loader: any = new FakeNode(9, '#document', null);
Object.assign(globalThis, { document: loader, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const { ProjectPage } = await import('../web/src/project-page.tsx');

const PART = /\bparts?\b/i;

/** Draws the Project page of an empty project. */
async function projectPage(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner' } });
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: [`/p/${project.id}/project`] }, createElement(Routes, null,
    createElement(Route, { path: 'p/:pid', element: createElement(Outlet, { context: { project, reload() {}, error: null, expState: { four_places: true, team_page: false } } }) },
      createElement(Route, { path: 'project', element: createElement(ProjectPage) })))),
  (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  return box;
}

test('the Structure link on the Project page says "components", not "parts"', () => {
  const hint = PLACE_LINKS.project.find((l) => l.to === 'structure')?.hint ?? '';
  assert.match(hint, /components/);
  assert.doesNotMatch(hint, PART);
});

test('the Project page headings and empty text say "components", not "parts"', async (t) => {
  const box = await projectPage(t);
  const heads = box.all().filter((n: any) => n.nodeName === 'H2').map((n: any) => n.textContent);
  assert.ok(heads.includes('Its components'), heads.join(' | '));
  const text: string = box.textContent;
  assert.match(text, /No components yet\. Open Structure to add the first one\./);
  assert.match(text, /its components, and everything else in this project/);
  for (const s of [...heads, text]) assert.doesNotMatch(s, PART);
});

test('the Settings assistant notice says "components", not "parts"', () => {
  const page = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  const notice = /What leaves your server:<\/strong>([^<]*)/.exec(page)?.[1] ?? '';
  assert.match(notice, /definition, components, feature names and descriptions/);
  assert.doesNotMatch(notice, PART);
});
