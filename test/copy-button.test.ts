// The Copy button says "Copied" only when the text really was copied. When the browser refuses, a "Copy by hand" box shows
// the text; "Try again" tells the truth about the second try; and a text that cannot be loaded copies nothing and says so.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

class Node extends FakeNode {
  contains(n: unknown) { return n === this || this.all().includes(n as FakeNode); }
  focus() { this.ownerDocument.activeElement = this; }
  select() {} setSelectionRange() {} remove() {}
  get isConnected() { let n: FakeNode | null = this; while (n?.parentNode) n = n.parentNode; return n === this.ownerDocument.root; }
  get tabIndex() { return this.attributes.tabindex === '-1' ? -1 : 0; }
  getClientRects() { return [1]; }
  matches() { return false; }
  querySelectorAll() { return this.all().filter((n) => ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(n.nodeName)); }
  removeChild(n: FakeNode) {
    const gone = super.removeChild(n);
    if (this.ownerDocument.activeElement && (n as Node).contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null;
    return gone;
  }
}
const page: any = new Node(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node(3, '#text', page); n.nodeValue = text; return n; };
page.activeElement = null;
page.body = { appendChild() {} };
page.querySelectorAll = () => [];
const win = { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const { CopyButton } = await import('../web/src/copy-button.tsx');
const { ToastHost, dismiss } = await import('../web/src/toast.tsx');
const { createRoot } = await import('react-dom/client');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** What the browser does when asked to copy: `clipboard` is navigator.clipboard, `command` is the older copy command. */
const browser = { clipboard: 'works' as 'works' | 'rejects', command: false, written: [] as string[] };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { if (browser.clipboard === 'rejects') throw new Error('NotAllowedError'); browser.written.push(text); } } } });
page.execCommand = () => browser.command;

async function draw(t: TestContext, load: () => string | Promise<string>) {
  const box: Node = page.createElement('div');
  page.root = box; page.activeElement = null;
  Object.assign(browser, { clipboard: 'works', command: false, written: [] });
  const root = createRoot(box as unknown as Element);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // A message left on screen must not leak into the next test.
  t.after(async () => { await act(async () => root.unmount()); for (let id = 1; id < 100; id++) dismiss(id); });
  await act(async () => root.render(createElement('div', null, createElement(CopyButton, { load, children: 'Copy' }), createElement(ToastHost))));
  const settle = () => act(async () => { await new Promise((done) => setImmediate(done)); });
  const all = () => box.all();
  const button = () => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'CopyCopied')!;
  const dialog = () => all().find((n) => n.attributes.role === 'dialog');
  const named = (text: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === text)!;
  const live = () => all().find((n) => n.attributes.role === 'status' && n.attributes.class?.includes('sr-only'))!.textContent;
  const click = async (n: FakeNode) => { await act(async () => { await props(n).onClick({ currentTarget: n }); }); await settle(); };
  const toasts = () => all().filter((n) => n.attributes.role === 'alert' && n.attributes.class?.includes('enter-toast')).map((n) => n.all().find((x) => x.nodeName === 'SPAN')!.textContent);
  return { box, button, dialog, named, live, click, toasts, all };
}
// "Copied" sits in the button next to the label; the cell that is shown is the one without `invisible`.
const shown = (b: FakeNode) => b.all().filter((n) => n.nodeName === 'SPAN' && n.attributes.class?.includes('col-start-1') && !n.attributes.class.includes('invisible')).map((n) => n.textContent).join('');

test('clipboard works: the button reads Copied, the live region says so, and after 2.5 s the label is back', async (t) => {
  const view = await draw(t, () => 'secret text');
  assert.equal(shown(view.button()), 'Copy');
  await view.click(view.button());
  assert.deepEqual(browser.written, ['secret text']);
  assert.equal(shown(view.button()), 'Copied');
  assert.equal(view.live(), 'Copied');
  assert.equal(view.dialog(), undefined, 'no Copy by hand box');
  await act(async () => { t.mock.timers.tick(2400); });
  assert.equal(shown(view.button()), 'Copied', 'still Copied just before 2.5 s');
  await act(async () => { t.mock.timers.tick(100); });
  assert.equal(shown(view.button()), 'Copy');
  assert.equal(view.live(), '');
});

test('clipboard and copy command both refuse: Copy by hand shows the text in a read-only box, and Close gives the button the keyboard', async (t) => {
  const view = await draw(t, () => 'secret text');
  browser.clipboard = 'rejects';
  const button = view.button();
  button.focus();
  await view.click(button);
  const dialog = view.dialog()!;
  assert.ok(dialog, 'Copy by hand is open');
  assert.equal(dialog.attributes['aria-label'], 'Copy by hand');
  const box = view.all().find((n) => n.nodeName === 'TEXTAREA')!;
  assert.equal(props(box).value, 'secret text');
  assert.equal(props(box).readOnly, true);
  assert.equal(shown(view.button()), 'Copy', 'it does not claim Copied');
  assert.equal(view.live(), '');
  await view.click(view.named('Close'));
  assert.equal(view.dialog(), undefined);
  assert.equal(page.activeElement, button, 'the keyboard is back on the Copy button');
});

test('Try again: still refused says what to do; once the browser works it closes and shows Copied', async (t) => {
  const view = await draw(t, () => 'secret text');
  browser.clipboard = 'rejects';
  await view.click(view.button());
  assert.ok(view.dialog());
  const stillText = 'Still not copied. Press and hold the selected text and choose Copy.';
  const has = () => view.all().some((n) => n.textContent === stillText);
  assert.equal(has(), false, 'no warning before the second try');
  await view.click(view.named('Try again'));
  assert.ok(view.dialog(), 'the box stays open');
  assert.equal(has(), true, 'it says it is still not copied');
  assert.equal(shown(view.button()), 'Copy');
  browser.clipboard = 'works';
  await view.click(view.named('Try again'));
  assert.equal(view.dialog(), undefined, 'the box closes');
  assert.equal(has(), false);
  assert.equal(shown(view.button()), 'Copied');
  assert.equal(view.live(), 'Copied');
  assert.deepEqual(browser.written, ['secret text']);
});

test('load throws: a message says Nothing was copied and why, no box opens, and Copied is not shown', async (t) => {
  const view = await draw(t, () => { throw new Error('The planner did not answer.'); });
  await view.click(view.button());
  assert.deepEqual(view.toasts(), ['Nothing was copied. The planner did not answer.']);
  assert.equal(view.dialog(), undefined);
  assert.equal(shown(view.button()), 'Copy');
  assert.equal(view.live(), '');
  assert.deepEqual(browser.written, []);
});

test('load rejects (async): the same message, and nothing is copied', async (t) => {
  const view = await draw(t, async () => { throw new Error('Gone.'); });
  await view.click(view.button());
  assert.deepEqual(view.toasts(), ['Nothing was copied. Gone.']);
  assert.equal(view.dialog(), undefined);
  assert.equal(shown(view.button()), 'Copy');
  assert.deepEqual(browser.written, []);
});

test('async load that resolves works like a string, both when copying and when copying by hand', async (t) => {
  const view = await draw(t, async () => 'later text');
  await view.click(view.button());
  assert.deepEqual(browser.written, ['later text']);
  assert.equal(shown(view.button()), 'Copied');
  assert.equal(view.dialog(), undefined);
  await act(async () => { t.mock.timers.tick(2500); });
  browser.clipboard = 'rejects';
  await view.click(view.button());
  assert.equal(props(view.all().find((n) => n.nodeName === 'TEXTAREA')!).value, 'later text');
});
