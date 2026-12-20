// Leaving New project halfway asks a question that names a button really shown on that question, and says nothing
// about comments. Other forms keep the usual words.
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ComponentType } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { QUESTION, createUnsaved, unsaved } from '../web/src/unsaved.ts';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
afterEach(() => { unsaved.pending()?.stay(); });

async function open(t: TestContext) {
  let Screen: ComponentType | undefined;
  const Late = () => (Screen ? createElement(Screen) : null);
  const router = createMemoryRouter([{ path: '/', element: createElement(Outlet, { context: { project: null, reload() {} } }), children: [{ index: true, element: createElement(Late) }, { path: '*', element: null }] }]);
  t.after(() => router.dispose());
  Screen = (await import('../web/src/pages-projects.tsx')).NewProject;
  const box = await draw(t, createElement(RouterProvider, { router }), () => []);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (label: string) => box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  return {
    buttons: () => box.all().filter((n) => n.nodeName === 'BUTTON').map((n) => n.textContent as string),
    type: (value: string) => act(async () => props(box.all().find((n) => n.attributes.id === 'q')).onChange({ target: { value } })),
    press: (label: string) => act(async () => { const b = button(label); assert.ok(b, `no “${label}” button`); props(b).onClick(); }),
    /** Tries to leave the page and returns the question that comes up. */
    leave() {
      let left = false;
      unsaved.leave({ by: 'opening a page', from: '/new', to: '/elsewhere' }, () => { left = true; });
      const q = unsaved.pending();
      assert.ok(q, 'no question was asked');
      assert.equal(left, false);
      return q.words;
    },
  };
}

/** The quoted button names in a question's body. */
const named = (body: string) => [...body.matchAll(/“([^”]+)”/g)].map((m) => m[1]).filter((n) => n !== 'Keep editing');

test('New project: on every question the leave question names a button shown there, and no comment', async (t) => {
  const form = await open(t);
  await form.type('Garden app');
  for (let step = 0; ; step++) {
    const words = form.leave();
    const shown = form.buttons();
    assert.equal(words.title, 'Discard unsaved changes?');
    assert.deepEqual([words.stay, words.leave], ['Keep editing', 'Discard changes']);
    assert.doesNotMatch(words.body, /comment|“Save”|“Create”/i, `step ${step}: ${words.body}`);
    const buttons = named(words.body);
    assert.ok(buttons.length > 0, words.body);
    // The first button it names is on screen now; any later one is on the question that follows.
    assert.ok(shown.includes(buttons[0]), `step ${step}: “${buttons[0]}” is not among ${shown}`);
    unsaved.pending()!.stay();
    if (!shown.includes('Next') && !shown.includes('Skip for now')) break;
    await form.press(shown.includes('Next') ? 'Next' : 'Skip for now');
    await form.type('an answer');
  }
});

test('New project: the middle questions point to Save and finish later, the last to Finish and review', async (t) => {
  const form = await open(t);
  await form.type('Garden app');
  assert.match(form.leave().body, /press “Next”, then press “Save and finish later” on the next question/);
  unsaved.pending()!.stay();
  await form.press('Next');
  await form.type('A garden planner');
  assert.deepEqual(named(form.leave().body), ['Save and finish later']);
  unsaved.pending()!.stay();
  while (!form.buttons().includes('Finish and review')) {
    await form.press(form.buttons().includes('Next') ? 'Next' : 'Skip for now');
    await form.type('an answer');
  }
  assert.deepEqual(named(form.leave().body), ['Finish and review']);
});

test('New project: when the name is empty, saving is off, so it says to give a name first', async (t) => {
  const form = await open(t);
  await form.type('Garden app');
  await form.press('Next');
  await form.type('A garden planner');
  await form.press('Back');
  await form.type('');
  const first = form.leave().body; // question 1, only “Next” is shown
  unsaved.pending()!.stay();
  assert.match(first, /give the project a name, then press “Next”/);
  assert.ok(form.buttons().includes('Next'));
  assert.doesNotMatch(first, /comment/i);
});

test('other forms keep the usual question', () => {
  const stack = createUnsaved();
  const plain = { panel: null, dirty: true };
  stack.add(plain);
  stack.ask(() => {});
  assert.deepEqual(stack.pending()?.words, QUESTION);
  assert.match(QUESTION.body, /“Save” or “Create”/);
  assert.match(QUESTION.body, /“Add comment”/);
});

test('New project text still counts as typed, so a login that runs out says so', async (t) => {
  const form = await open(t);
  assert.equal(unsaved.typed(), false);
  await form.type('Garden app');
  assert.equal(unsaved.typed(), true);
});
