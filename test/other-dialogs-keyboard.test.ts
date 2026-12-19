// Search, Quick add and Copy by hand keep the keyboard like every other dialog: Tab stays inside while the dialog is the one
// on top (layers.ts) and is given up to a question opened over it, Escape closes the dialog from anywhere in it, and closing
// gives the keyboard back to the control that opened it. They use keepTabInside and holdFocus from panel.ts, with no Tab wrap of their own.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openLayer } from '../web/src/layers.ts';
import { FakeNode } from './fake-page.ts';

const web = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// A page that knows where the keyboard is, and which controls Tab can reach.
const STOPS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
class Node extends FakeNode {
  contains(n: unknown) { return n === this || this.all().includes(n as FakeNode); }
  focus() { this.ownerDocument.activeElement = this; }
  select() {} setSelectionRange() {} remove() {}
  get isConnected() { let n: FakeNode | null = this; while (n?.parentNode) n = n.parentNode; return n === this.ownerDocument.root; }
  get tabIndex() { return this.attributes.tabindex === '-1' ? -1 : 0; }
  getClientRects() { return [1]; }
  matches() { return false; }
  querySelectorAll() { return this.all().filter((n) => STOPS.has(n.nodeName)); }
  removeChild(n: FakeNode) {
    const gone = super.removeChild(n);
    if (this.ownerDocument.activeElement && (n as Node).contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null;
    return gone;
  }
}
const listeners: { type: string; fn: (e: any) => void; capture: boolean }[] = [];
const page: any = new Node(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node(3, '#text', page); n.nodeValue = text; return n; };
page.activeElement = null;
page.body = { appendChild() {} };
page.querySelectorAll = () => [];
page.execCommand = () => false; // the browser refuses to copy, so Copy by hand opens
const win = {
  document: page, HTMLIFrameElement: class {},
  addEventListener: (type: string, fn: (e: any) => void, capture?: boolean | { capture?: boolean }) => listeners.push({ type, fn, capture: capture === true }),
  removeEventListener: (type: string, fn: (e: any) => void) => { const at = listeners.findIndex((l) => l.type === type && l.fn === fn); if (at !== -1) listeners.splice(at, 1); },
};
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`);
const { CommandPalette } = await load('palette.tsx');
const { QuickAddDialog } = await load('quickadd.tsx');
const { CopyButton } = await load('copy-button.tsx');
const { createRoot } = await import('react-dom/client');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const label = (n: FakeNode | null) => (n as any)?.attributes?.['aria-label'] ?? n?.textContent ?? 'nothing';
const dialogs = (box: FakeNode) => box.all().filter((n) => n.attributes.role === 'dialog');

/** Tab as the browser sends it: the listeners on the window see it first, on the way in. */
function press(key: string, shiftKey = false) {
  const e = { key, shiftKey, repeat: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  for (const l of listeners.filter((x) => x.type === 'keydown' && x.capture)) l.fn(e);
  return e;
}
/** A key pressed on `from`: it reaches each element's own key handling on the way up, until one stops it, as React does. */
function bubble(from: FakeNode, key: string) {
  const e = { key, repeat: false, nativeEvent: { isComposing: false }, stopped: false, stopPropagation() { this.stopped = true; }, preventDefault() {} };
  for (let n: FakeNode | null = from; n && !e.stopped; n = n.parentNode) props(n)?.onKeyDown?.(e);
  return e;
}

/** Draws `screen` (with a button before it, that opens it) in a page where the keyboard can be tracked. */
async function draw(t: TestContext, screen: (open: boolean) => any, planner: (url: string) => unknown = () => []) {
  const box: Node = page.createElement('div');
  page.root = box; page.activeElement = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(await planner(String(url))))) as typeof fetch;
  const root = createRoot(box as unknown as Element);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  let opener: Node | null = null;
  const show = async (open: boolean) => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
      createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p' } } }) },
        createElement(Route, { path: '*', element: createElement('div', null, createElement('button', { key: 'o', ref: (n: unknown) => { opener = n as Node | null; } }, 'Opener'), screen(open)) }))))));
    await act(async () => { t.mock.timers.tick(300); await new Promise((done) => setImmediate(done)); });
  };
  return { box, show, opener: () => opener! };
}

test('Search: Escape closes it from the box and from a result, and once only', async (t) => {
  let closed = 0;
  const view = await draw(t, (open) => createElement(CommandPalette, { open, onClose: () => { closed++; } }), () => [{ id: 'a', kind: 'feature', project_id: 'p', title: 'Alpha', data: {} }]);
  await view.show(true);
  const [dialog] = dialogs(view.box);
  const input = view.box.all().find((n) => n.nodeName === 'INPUT')!;
  await act(async () => { props(input).onChange({ target: { value: 'al' } }); });
  await act(async () => { t.mock.timers.tick(300); await new Promise((done) => setImmediate(done)); });
  const result = view.box.all().find((n) => n.nodeName === 'BUTTON' && /Alpha/.test(n.textContent) && n !== view.opener())!;
  assert.ok(result, 'a result is on screen');
  for (const from of [input, result, dialog]) {
    closed = 0;
    const e = bubble(from, 'Escape');
    assert.equal(closed, 1, `Escape from ${from.nodeName} closes Search once`);
    assert.equal(e.stopped, true, 'and the dialogs under it do not also get the key');
  }
  closed = 0;
  bubble(result, 'ArrowDown'); bubble(result, 'a');
  assert.equal(closed, 0, 'other keys leave it open');
});

test('Search: Escape and Tab go to a question opened over it, and come back when it is answered', async (t) => {
  let closed = 0;
  const view = await draw(t, (open) => createElement(CommandPalette, { open, onClose: () => { closed++; } }));
  await view.show(true);
  const [dialog] = dialogs(view.box);
  const input = view.box.all().find((n) => n.nodeName === 'INPUT')!;
  const question = page.createElement('div');
  const answer = openLayer(question as any);
  assert.equal(bubble(dialog, 'Escape').stopped, false, 'Escape is left for the question');
  assert.equal(closed, 0);
  input.focus();
  assert.equal(press('Tab').defaultPrevented, false, 'Search does not take Tab from the question');
  assert.equal(press('Tab', true).defaultPrevented, false);
  answer();
  const wrap = press('Tab', true);
  assert.equal(wrap.defaultPrevented, true, 'with the question answered, Search keeps the keyboard inside again');
  bubble(dialog, 'Escape');
  assert.equal(closed, 1);
});

test('Search: Tab wraps inside it, Shift+Tab too, and the keyboard comes back to the opener when it closes', async (t) => {
  const view = await draw(t, (open) => createElement(CommandPalette, { open, onClose() {} } as never));
  await view.show(false);
  view.opener().focus();
  await view.show(true);
  const [dialog] = dialogs(view.box);
  const input = view.box.all().find((n) => n.nodeName === 'INPUT')!;
  assert.equal(page.activeElement, input, 'the box takes the keyboard');
  const close = view.box.all().find((n) => n.nodeName === 'BUTTON' && n !== view.opener())!;
  assert.equal(label(close), 'Close', 'two stops: the box, then Close');
  assert.equal(press('Tab').defaultPrevented, false, 'Tab from the box goes on to Close by itself');
  close.focus();
  assert.equal(press('Tab').defaultPrevented, true, 'Tab from Close is taken');
  assert.equal(page.activeElement, input, 'and wraps back to the box');
  assert.equal(press('Tab', true).defaultPrevented, true, 'Shift+Tab from the box is taken');
  assert.equal(page.activeElement, close, 'and wraps to Close');
  assert.equal(press('Tab', true).defaultPrevented, false, 'Shift+Tab from Close goes back to the box by itself');
  view.opener().focus();
  press('Tab');
  assert.equal(page.activeElement, input, 'the keyboard cannot be outside it');
  view.opener().focus();
  press('Tab', true);
  assert.equal(page.activeElement, input, 'Shift+Tab from outside it comes in too');
  assert.equal(dialog.attributes.tabindex, '-1', 'a click on empty space inside leaves the keyboard in the dialog');
  await view.show(false);
  assert.equal(page.activeElement, view.opener(), 'closing gives the keyboard back to the button that opened it');
});

test('Quick add: the title takes the keyboard, Tab wraps, and closing gives it back to the opener', async (t) => {
  let closed = 0;
  const view = await draw(t, (open) => createElement(QuickAddDialog, { open, onClose: () => { closed++; } }));
  await view.show(false);
  view.opener().focus();
  await view.show(true);
  const [dialog] = dialogs(view.box);
  const stops = view.box.all().filter((n) => STOPS.has(n.nodeName) && n !== view.opener());
  assert.equal(label(page.activeElement), 'Title');
  stops.at(-1)!.focus();
  assert.equal(press('Tab').defaultPrevented, true);
  assert.equal(page.activeElement, stops[0], 'Tab on the last control goes to the first');
  assert.equal(press('Tab', true).defaultPrevented, true);
  assert.equal(page.activeElement, stops.at(-1), 'Shift+Tab on the first goes to the last');
  view.opener().focus();
  press('Tab');
  assert.equal(page.activeElement, stops[0], 'the keyboard cannot be outside it');
  assert.equal(dialog.attributes.tabindex, '-1');
  await view.show(false);
  assert.equal(page.activeElement, view.opener(), 'the keyboard is on the button that opened it');
  assert.equal(closed, 0);
});

test('Quick add: Escape closes it from any control and from the dialog, and leaves a question over it alone', async (t) => {
  let closed = 0;
  const view = await draw(t, (open) => createElement(QuickAddDialog, { open, onClose: () => { closed++; } }));
  await view.show(true);
  const [dialog] = dialogs(view.box);
  for (const from of view.box.all().filter((n) => STOPS.has(n.nodeName) && n !== view.opener()).concat(dialog)) {
    closed = 0;
    const e = bubble(from, 'Escape');
    assert.equal(closed, 1, `Escape from ${label(from)}`);
    assert.equal(e.stopped, true);
  }
  const answer = openLayer(page.createElement('div') as any);
  closed = 0;
  assert.equal(bubble(dialog, 'Escape').stopped, false);
  assert.equal(closed, 0, 'a question on top takes Escape');
  view.box.all().find((n) => STOPS.has(n.nodeName) && (dialog as Node).contains(n))!.focus(); // the first control, where Shift+Tab wraps
  assert.equal(press('Tab', true).defaultPrevented, false, 'and Tab');
  answer();
  assert.equal(press('Tab', true).defaultPrevented, true);
});

test('Copy by hand: the text is selected, Tab stays inside, Escape closes it and the keyboard returns to the Copy button', async (t) => {
  const view = await draw(t, () => createElement(CopyButton, { load: () => 'secret text' }, 'Copy'));
  await view.show(true);
  const copy = view.box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'CopyCopied')!;
  copy.focus();
  await act(async () => { await props(copy).onClick({ currentTarget: copy }); });
  const [dialog] = dialogs(view.box);
  assert.ok(dialog, 'the browser refused, so Copy by hand is open');
  assert.equal(label(page.activeElement), 'Text to copy');
  const stops = view.box.all().filter((n) => STOPS.has(n.nodeName) && (dialog as Node).contains(n));
  stops.at(-1)!.focus();
  assert.equal(press('Tab').defaultPrevented, true);
  assert.equal(page.activeElement, stops[0]);
  let e: ReturnType<typeof bubble>;
  await act(async () => { e = bubble(stops[0], 'Escape'); });
  assert.equal(e!.stopped, true);
  assert.deepEqual(dialogs(view.box), [], 'Escape closes it');
  assert.equal(page.activeElement, copy, 'the keyboard is on the Copy button again');
});

test('Copy by hand: a question opened over it keeps Tab and Escape', async (t) => {
  const view = await draw(t, () => createElement(CopyButton, { load: () => 'secret text' }, 'Copy'));
  await view.show(true);
  const copy = view.box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'CopyCopied')!;
  copy.focus();
  await act(async () => { await props(copy).onClick({ currentTarget: copy }); });
  const [dialog] = dialogs(view.box);
  const answer = openLayer(page.createElement('div') as any);
  assert.equal(bubble(dialog, 'Escape').stopped, false);
  assert.equal(dialogs(view.box).length, 1, 'still open under the question');
  assert.equal(press('Tab').defaultPrevented, false);
  answer();
  await act(async () => { assert.equal(bubble(dialog, 'Escape').stopped, true); });
  assert.equal(dialogs(view.box).length, 0, 'and with the question gone, Escape closes it');
});

test('the three dialogs use the shared Tab and focus helpers, and none wraps Tab or returns focus by itself', () => {
  for (const file of ['palette.tsx', 'quickadd.tsx', 'copy-button.tsx']) {
    const source = web(file);
    assert.match(source, /useTabInside\(dialog/, `${file}: Tab stays inside through keepTabInside`);
    assert.match(source, /holdFocus<HTMLElement>\(/, `${file}: the keyboard goes in and back through holdFocus`);
    assert.match(source, /useLayer\(dialog/, `${file}: it is recorded as a dialog`);
    assert.doesNotMatch(source, /shiftKey|key === 'Tab'|addEventListener\('keydown'/, `${file}: a second Tab wrap`);
    assert.doesNotMatch(source, /opener\.current\?\.focus\(\)/, `${file}: puts the keyboard back by hand`);
    assert.match(source, /isOnTop\(dialog\.current\)\) return;[^\n]*key === 'Escape'\) \{ e\.stopPropagation\(\); onClose\(\);/, `${file}: Escape belongs to the dialog on top`);
    assert.match(source, /tabIndex=\{-1\}/, `${file}: the dialog can hold the keyboard itself`);
  }
  const ui = web('ui.tsx');
  assert.match(ui, /keepTabInside\(e, tabStops\(dialog\.current!\), document\.activeElement\)/);
  assert.match(ui, /if \(!isOnTop\(dialog\.current\)\) return;/, 'useTabInside gives Tab to the dialog on top only');
});
