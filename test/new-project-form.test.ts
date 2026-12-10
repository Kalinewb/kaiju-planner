// New project and Project definition: the name question says Next and is greyed out until a name is typed, and both
// pages count the same questions, with the rest called optional.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ComponentType } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { KINDS } from '../shared/schema.ts';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/pages-projects.tsx';

async function open(t: TestContext, name: 'NewProject' | 'Definition', data: Record<string, string> = {}) {
  const project = { id: 'p1', project_id: null, kind: 'project', title: data.name ?? '', status: 'Idea', data, flags: {}, prov: {}, approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' };
  // The page itself must be there before React is loaded, so the module is imported inside the drawn route.
  let Screen: ComponentType | undefined;
  const Late = () => (Screen ? createElement(Screen) : null);
  const router = createMemoryRouter([{ path: '/', element: createElement(Outlet, { context: { project, reload() {} } }), children: [{ index: true, element: createElement(Late) }, { path: '*', element: null }] }]);
  t.after(() => router.dispose());
  Screen = (await import(file))[name];
  const box = await draw(t, createElement(RouterProvider, { router }), () => []);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: FakeNode) => boolean) => { const n = box.all().find(what); assert.ok(n, 'not on screen'); return n; };
  const next = () => find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Next');
  return {
    box,
    text: () => box.textContent,
    next: () => props(next()),
    press: () => act(async () => props(next()).onClick()),
    type: (value: string) => act(async () => props(find((n) => n.attributes.id === 'q')).onChange({ target: { value } })),
    buttons: () => box.all().filter((n) => n.nodeName === 'BUTTON').map((n) => n.textContent),
    placeholder: (id: string) => props(find((n) => n.attributes.id === id)).placeholder as string,
  };
}

test('the name question says Next, greyed out until a name is typed', async (t) => {
  const form = await open(t, 'NewProject');
  assert.equal(form.buttons().includes('Skip for now'), false);
  assert.equal(form.next()['aria-disabled'], true);
  await form.type('   ');
  assert.equal(form.next()['aria-disabled'], true);
  await form.type('Garden app');
  assert.equal(form.next()['aria-disabled'], false);
  assert.doesNotMatch(form.next().className, /(^| )opacity-50( |$)/);
});

test('Project definition counts the questions the guided form asks, and calls the rest optional', async (t) => {
  const form = await open(t, 'NewProject');
  await form.type('Garden app');
  const total = Number(/Question 1 of (\d+)/.exec(form.text())![1]);

  const page = await open(t, 'Definition', { name: 'Garden app', description: 'Beds', vision: 'Green' });
  const optional = KINDS.project.fields.filter((f) => f.advanced).length;
  assert.equal(total + optional, KINDS.project.fields.length);
  assert.ok(page.text().includes(`2 of ${total} questions answered.`), page.text());
  assert.ok(page.text().includes(`1 of ${optional} optional ones answered.`));
  assert.ok(page.text().includes(`Optional questions (${optional})`));
  // The help names what an empty box shows.
  assert.ok(page.text().includes("An empty box says 'Not answered yet'."));
  assert.equal(page.placeholder('f-problem'), 'Not answered yet');
  assert.equal(page.placeholder('f-scope'), 'Not answered yet');
});

test('every question the guided form asks is one Project definition counts, not an optional one', async (t) => {
  const form = await open(t, 'NewProject');
  let saved: Record<string, string> = {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') saved = JSON.parse(String(init.body)).data;
    return new Response(JSON.stringify({ id: 'p2' }));
  }) as typeof fetch; // `draw` puts the real one back
  const press = (label: string) => act(async () => {
    const n: any = form.box.all().find((x) => x.nodeName === 'BUTTON' && x.textContent === label);
    n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!].onClick();
  });
  await form.type('Garden app');
  while (form.buttons().includes('Next') || form.buttons().includes('Skip for now')) {
    await press(form.buttons().includes('Next') ? 'Next' : 'Skip for now');
    await form.type('an answer');
  }
  await press('Finish and review');
  const main = KINDS.project.fields.filter((f) => !f.advanced).map((f) => f.key);
  assert.deepEqual(Object.keys(saved), main);
});
