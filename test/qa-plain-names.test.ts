// New records made on the Test checklists page use plain words, not "QA": the name given to a checklist when
// none is typed, and the text of an issue made from a failed check. Saved records keep their names.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

async function open(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Lock', part_id: part.id } });
  const old = store.create({ kind: 'qa', project_id: project.id, data: { name: 'QA: Hinge', items: JSON.stringify([{ id: 'a', text: 'Opens', state: 'fail', note: '' }]) } });
  const read = (url: string) => {
    const [path, query] = url.split('?');
    const id = path.split('/')[3];
    return id ? { entity: store.get(id) } : store.list(Object.fromEntries(new URLSearchParams(query)));
  };
  const qaFile: string = '../web/src/qa.tsx';
  // The page has to exist before qa.tsx loads React DOM, so draw an empty one first.
  await draw(t, createElement('div'), () => []);
  const { QaPage } = await import(qaFile);
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) })))), read);
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const answer = init.method === 'POST' ? store.create(body) : init.method === 'PATCH' ? store.update(url.split('/')[3], body) : read(url);
    return new Response(JSON.stringify(answer), { status: init.method === 'POST' ? 201 : 200 });
  }) as typeof fetch;
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const toastFile: string = '../web/src/toast.tsx';
  const { dismiss } = await import(toastFile);
  t.after(() => { for (let i = 1; i < 10; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // messages and the autosave wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  return {
    store, project, part, feature, old,
    async press(name: string) {
      const b: any = box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
      assert.ok(b, `no button “${name}”`);
      await act(async () => { props(b).onClick({}); });
      await settle();
    },
    async choose(id: string, value: string) {
      const n: any = box.all().find((x: any) => x.nodeName === 'SELECT' && props(x).id === id);
      await act(async () => { props(n).onChange({ target: { value } }); });
    },
    /** Names of the checklists made after the page was opened. */
    made: () => store.list({ project_id: project.id, kind: 'qa' }).filter((q) => q.id !== old.id).map((q) => q.title),
  };
}

for (const { from, choice, name } of [
  { from: 'a feature', choice: 'qn-feat', name: 'Test checklist: Lock' },
  { from: 'a component', choice: 'qn-comp', name: 'Test checklist: Gate' },
  { from: 'nothing', choice: null, name: 'Test checklist' },
]) {
  test(`plain names: a checklist made from ${from} with no name typed is called “${name}”`, async (t) => {
    const page = await open(t);
    await page.press('New checklist');
    if (choice) await page.choose(choice, choice === 'qn-feat' ? page.feature.id : page.part.id);
    await page.press('Create checklist');
    assert.deepEqual(page.made(), [name]);
    assert.equal(page.store.get(page.old.id).title, 'QA: Hinge', 'a saved checklist keeps its name');
  });
}

test('plain names: an issue made from a failed check says “test checklist” and “Test run”', async (t) => {
  const page = await open(t);
  await page.press('Report issue');
  const [issue] = page.store.list({ project_id: page.project.id, kind: 'issue' });
  assert.equal(issue.data.problem, 'Failed in the test checklist "QA: Hinge": Opens');
  assert.match(issue.data.found_in, /^Test run \d{4}-\d{2}-\d{2}$/);
  assert.match(page.store.get(page.old.id).data.items, /Issue created/);
});
