// Quick add's "What to add" choice is a radio group and behaves as one: one Tab stop (the chosen option),
// and the arrow keys, Home and End move both the choice and the keyboard, in the one-line form and the dialog.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

let focused: FakeNode | null = null;
Object.assign(FakeNode.prototype, { focus(this: FakeNode) { focused = this; } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const quickFile: string = '../web/src/quickadd.tsx';
const { QuickAdd, QuickAddDialog } = await import(quickFile);

async function show(t: TestContext, dialog: boolean) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('[]')) as typeof fetch;
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const shown = dialog ? createElement(QuickAddDialog, { open: true, onClose: () => {} }) : createElement(QuickAdd);
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1' } } }) }, createElement(Route, { path: '*', element: shown }))))));
  const reactProps = (n: FakeNode): any => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const choices = () => box.all().filter((n) => n.attributes.role === 'radio');
  const chosen = () => choices().filter((n) => n.attributes['aria-checked'] === 'true');
  return {
    chosen: () => chosen().map((n) => n.textContent),
    tabStops: () => choices().filter((n) => reactProps(n).tabIndex === 0).map((n) => n.textContent),
    others: () => choices().filter((n) => reactProps(n).tabIndex === -1).length,
    placeholder: () => reactProps(box.all().find((n) => n.nodeName === 'INPUT')!).placeholder as string,
    button: () => box.all().filter((n) => n.nodeName === 'BUTTON').at(-1)!.textContent,
    async click(name: string) { await act(async () => { reactProps(choices().find((n) => n.textContent === name)!).onClick(); }); },
    /** Presses a key on the chosen option; says whether the browser's own action was stopped. */
    async press(key: string, held: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) {
      let stopped = false;
      focused = null;
      await act(async () => { reactProps(chosen()[0]).onKeyDown({ key, ...held, preventDefault() { stopped = true; } }); });
      return stopped;
    },
  };
}

for (const { where, dialog, prefix } of [{ where: 'the one-line form', dialog: false, prefix: '+ Add' }, { where: 'the dialog', dialog: true, prefix: 'Add' }]) {
  test(`${where}: the chosen option is the only Tab stop`, async (t) => {
    const view = await show(t, dialog);
    assert.deepEqual(view.tabStops(), ['Idea']);
    assert.equal(view.others(), 2);
  });

  test(`${where}: arrows, Home and End move the choice, the keyboard, the hint and the button`, async (t) => {
    const view = await show(t, dialog);
    const hints = { Idea: 'Something it could do…', Issue: 'What is wrong…', Task: 'A piece of work to do…' };
    const steps: [string, keyof typeof hints][] = [
      ['ArrowRight', 'Issue'], ['ArrowRight', 'Task'], ['ArrowRight', 'Idea'], ['ArrowLeft', 'Task'], ['ArrowLeft', 'Issue'],
      ['ArrowDown', 'Task'], ['ArrowDown', 'Idea'], ['ArrowUp', 'Task'], ['Home', 'Idea'], ['End', 'Task'],
    ];
    for (const [key, name] of steps) {
      assert.equal(await view.press(key), true, key);
      assert.deepEqual(view.chosen(), [name], key);
      assert.deepEqual(view.tabStops(), [name], key);
      assert.equal(focused?.textContent, name, key);
      assert.equal(view.placeholder(), hints[name], key);
      assert.equal(view.button(), `${prefix} ${name.toLowerCase()}`, key);
    }
  });

  test(`${where}: other keys, and arrows held with Alt, Ctrl or ⌘, are left to the browser and the dialog`, async (t) => {
    const view = await show(t, dialog);
    for (const key of ['Escape', 'Enter', 'Tab', ' ']) assert.equal(await view.press(key), false, key);
    for (const held of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) assert.equal(await view.press('ArrowLeft', held), false);
    assert.deepEqual(view.chosen(), ['Idea']);
  });

  test(`${where}: a click still chooses`, async (t) => {
    const view = await show(t, dialog);
    await view.click('Issue');
    assert.deepEqual(view.chosen(), ['Issue']);
    assert.deepEqual(view.tabStops(), ['Issue']);
    assert.equal(view.button(), `${prefix} issue`);
  });
}
