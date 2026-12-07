import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import ts from 'typescript';
import { draw, FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/palette.tsx';
const { CommandPalette } = await import(page);

// Remember where the keyboard is, so Search can give it back to the button that opened it.
Object.assign(FakeNode.prototype, { focus(this: FakeNode) { this.ownerDocument.activeElement = this; } });
Object.defineProperty(FakeNode.prototype, 'isConnected', { get(this: FakeNode) { return !!this.parentNode; } });

const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];

/** The app's Search button and Search itself, opened from that button with one result listed. */
async function searchFor(t: TestContext, found: { id: string; kind: string }) {
  const seen = { closes: 0, address: '' };
  function App() {
    const [open, setOpen] = useState(false);
    const at = useLocation();
    seen.address = at.pathname + at.search;
    return createElement('div', null,
      createElement('button', { id: 'opener', onClick: () => setOpen(true) }, 'Search'),
      createElement(CommandPalette, { open, onClose: () => { seen.closes++; setOpen(false); } }));
  }
  const box = await draw(t, createElement(MemoryRouter, null, createElement(App)),
    (url) => (url.includes('q=') ? [{ ...found, project_id: 'p', title: 'Login', data: {} }] : []));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = (f: () => void) => act(async () => { f(); await new Promise<void>((done) => setImmediate(done)); });
  const opener = box.all().find((n) => n.attributes.id === 'opener')!;
  opener.focus();
  await settle(() => props(opener).onClick());
  const input = box.all().find((n) => n.nodeName === 'INPUT')!;
  await settle(() => t.mock.timers.tick(0));
  await settle(() => props(input).onChange({ target: { value: 'login' } }));
  await settle(() => t.mock.timers.tick(180));
  assert.equal(box.all().filter((n) => n.attributes.role === 'option').length, 1);

  /** Enter as a browser does it: unless the key is cancelled, it then presses whichever button has the keyboard. */
  const pressEnter = async () => {
    let cancelled = false;
    await settle(() => props(input).onKeyDown({ key: 'Enter', code: 'Enter', preventDefault() { cancelled = true; } }));
    const focused: FakeNode = input.ownerDocument.activeElement;
    if (!cancelled && focused.nodeName === 'BUTTON') await settle(() => props(focused).onClick());
  };
  const dialogs = () => box.all().filter((n) => n.attributes.role === 'dialog').length;
  return { seen, pressEnter, dialogs };
}

for (const [what, kind, id, address] of [
  ['a component', 'part', 'c1', '/p/p/n/c1'],
  ['a feature', 'feature', 'f1', '/p/p/features/f1'],
  ['an issue', 'issue', 'i1', '/p/p/issues?issue=i1'],
]) {
  test(`search: Enter on ${what} opens it and closes Search`, async (t) => {
    const s = await searchFor(t, { id, kind });
    assert.equal(s.dialogs(), 1);
    await s.pressEnter();
    assert.equal(s.seen.address, address);
    assert.equal(s.seen.closes, 1);
    assert.equal(s.dialogs(), 0);
  });
}
