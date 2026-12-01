// The dialog that is visibly on top owns Tab and Escape, not the one that comes last in the page. A Delete question in a
// side panel is later in the page than search, but search (Ctrl+K) or the question that Back brings up opens after it and
// is drawn above it, so the hidden question must not take Tab (Enter would answer it unseen). And when one question leads
// straight to another, the keyboard goes back to the control that started it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { isOnTop, layerHolding, openLayer, returnTarget, topLayer } from '../web/src/layers.ts';
import { holdFocus } from '../web/src/panel.ts';
import { FakeNode } from './fake-page.ts';

const web = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');
const part = (source: string, name: string) => new RegExp(`export function ${name}\\([\\s\\S]*?\\n}\\n`).exec(source)![0];

// A page element with just enough of the real one: it holds others, can take the keyboard and can be asked what is in it.
class El {
  zIndex = ''; style = this; inside: unknown[];
  constructor(inside: unknown[] = []) { this.inside = inside; }
  contains(el: unknown) { return el === this || this.inside.includes(el); }
}
const control = (connected = true) => ({ isConnected: connected, focus() {} });

test('on top: the dialog opened last is on top, wherever it sits in the page', () => {
  const question = new El(), search = new El();
  const closeQuestion = openLayer(question);
  assert.equal(isOnTop(question), true);
  const closeSearch = openLayer(search);
  assert.equal(isOnTop(search), true);
  assert.equal(isOnTop(question), false, 'the question under search must not own Tab');
  assert.equal(topLayer(), search);
  closeSearch();
  assert.equal(isOnTop(question), true, 'the question gets Tab back when search closes');
  closeQuestion();
  assert.equal(topLayer(), null);
  assert.equal(isOnTop(null), false);
});

test('on top: each dialog is drawn above the ones before it, and below the messages at the bottom', () => {
  const [a, b, c] = [new El(), new El(), new El()];
  const close = [openLayer(a), openLayer(b), openLayer(c)];
  const z = [a, b, c].map((e) => Number(e.zIndex));
  assert.ok(z[0] < z[1] && z[1] < z[2], `${z}`);
  assert.ok(z.every((n) => n >= 50 && n < 60), `${z}`);
  close.reverse().forEach((f) => f());
});

test('on top: closing twice, or closing one that is not on top, leaves the others as they were', () => {
  const [a, b] = [new El(), new El()];
  const closeA = openLayer(a), closeB = openLayer(b);
  closeA(); closeA();
  assert.equal(isOnTop(b), true);
  closeB();
  assert.equal(topLayer(), null);
});

test('on top: the keyboard goes back to the control that started the first question when one question leads to another', () => {
  const log: string[] = [];
  const deleteButton = { isConnected: true, focus: () => log.push('delete button') };
  const firstAnswer = { isConnected: true, focus: () => log.push('first answer') };
  const panel = new El([deleteButton]);
  const first = new El([firstAnswer]), second = new El();
  const closePanel = openLayer(panel, null);
  // The first question opened from the Delete button.
  const closeFirst = openLayer(first, deleteButton);
  const backFromFirst = holdFocus<typeof deleteButton>({ contains: () => false, focus: () => firstAnswer.focus() }, deleteButton);
  assert.equal(layerHolding(deleteButton)?.el, panel);
  // Answering it opens the second question at once: the first one is gone before the second looks for where the keyboard was.
  closeFirst(); firstAnswer.isConnected = false; backFromFirst();
  const closeSecond = openLayer(second, firstAnswer);
  const backFromSecond = holdFocus<typeof firstAnswer>({ contains: () => false, focus: () => {} }, firstAnswer);
  log.length = 0;
  closeSecond(); backFromSecond();
  assert.deepEqual(log, ['delete button'], 'the keyboard goes to the Delete button, not nowhere');
  closePanel();
});

test('on top: when that control is gone as well, the keyboard goes to the control that opened the panel', () => {
  const opener = control(), deleteButton = control(false), firstAnswer = control(false);
  const panel = new El([deleteButton]), first = new El([firstAnswer]);
  const closePanel = openLayer(panel, opener);
  const closeFirst = openLayer(first, deleteButton);
  closeFirst();
  const from = layerHolding(firstAnswer);
  assert.equal(from?.el, first, 'a question that just closed is still found');
  assert.equal(returnTarget(firstAnswer, from), opener);
  assert.equal(returnTarget(control(false), null), null, 'nothing to go back to');
  closePanel();
});

test('on top: a dialog opened over another gives the keyboard back into that one, not past it', () => {
  const deleteButton = control(), searchOpener = control();
  const question = new El([deleteButton, searchOpener]);
  const closeQuestion = openLayer(question, null);
  const closeSearch = openLayer(new El(), searchOpener);
  closeSearch();
  assert.equal(returnTarget(searchOpener, layerHolding(searchOpener)), searchOpener);
  closeQuestion();
});

// The real Confirm, Tab and Escape, in a page where the question on top comes first in the page.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

class Node extends FakeNode {
  zIndexValue = '';
  contains(n: unknown) { return n === this || this.all().includes(n as FakeNode); }
  focus() { this.ownerDocument.activeElement = this; }
  get isConnected() { let n: FakeNode | null = this; while (n?.parentNode) n = n.parentNode; return n?.nodeType === 9 || n === this.ownerDocument.root; }
  get tabIndex() { return 0; }
  getClientRects() { return [1]; }
  matches() { return false; }
  querySelectorAll(selector: string) { return /button/.test(selector) ? this.all().filter((n) => n.nodeName === 'BUTTON') : []; }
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
page.querySelectorAll = () => [];
const win = {
  document: page, HTMLIFrameElement: class {},
  addEventListener: (type: string, fn: (e: any) => void, capture?: boolean | { capture?: boolean }) => listeners.push({ type, fn, capture: capture === true }),
  removeEventListener: (type: string, fn: (e: any) => void) => { const at = listeners.findIndex((l) => l.type === type && l.fn === fn); if (at !== -1) listeners.splice(at, 1); },
};
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });
const uiFile: string = '../web/src/ui.tsx';
const { Confirm } = await import(uiFile);
const { createRoot } = await import('react-dom/client');

/** Presses a key as the browser would: listeners on the way in first, then the ones on the way out, unless one stops it. */
function press(key: string, shiftKey = false) {
  const e = { key, shiftKey, repeat: false, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  for (const l of [...listeners.filter((x) => x.type === 'keydown' && x.capture), ...listeners.filter((x) => x.type === 'keydown' && !x.capture)]) { if (!e.stopped || l.capture) l.fn(e); }
  return e;
}
const buttons = (n: FakeNode) => n.all().filter((x) => x.nodeName === 'BUTTON');
const label = (n: FakeNode | null) => n?.textContent ?? 'nothing';

test('on top: with two questions open, Tab and Escape belong to the one that opened last, even when it is earlier in the page', async (t) => {
  const box: Node = page.createElement('div');
  page.root = box;
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  const log: string[] = [];
  const ask = (name: string) => createElement(Confirm, { key: name, title: name, body: 'Sure?', confirmLabel: `Yes ${name}`, cancelLabel: `No ${name}`, onConfirm: () => log.push(`confirm ${name}`), onCancel: () => log.push(`cancel ${name}`) });

  // The Delete question opens first.
  await act(async () => root.render(createElement('div', null, ask('Delete'))));
  assert.equal(label(page.activeElement), 'Yes Delete');
  // Then the second one opens, and it sits before the first in the page (as search does, or a panel's own question).
  await act(async () => root.render(createElement('div', null, ask('Search'), ask('Delete'))));
  const [search, del] = box.all().filter((n) => n.attributes.role === 'dialog');
  assert.equal(search.attributes['aria-label'], 'Search');
  assert.ok(Number((search as any).style.zIndex) > Number((del as any).style.zIndex), 'the later one is drawn above');

  // Tab on the last button of the question below must not stay there, and Tab in the top one wraps inside it.
  buttons(search)[1].focus();
  const wrapped = press('Tab');
  assert.equal(wrapped.defaultPrevented, true);
  assert.equal(label(page.activeElement), 'No Search', 'Tab wrapped inside the top question');
  buttons(del)[1].focus();
  press('Tab');
  assert.equal(label(page.activeElement), 'No Search', 'a key pressed on the hidden question comes back to the top one');

  // Escape answers only the top one.
  press('Escape');
  assert.deepEqual(log, ['cancel Search']);
});

test('on top: the keyboard goes back to the control that started it when one question leads straight to another', async (t) => {
  const box: Node = page.createElement('div');
  page.root = box;
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  const ask = (name: string) => createElement(Confirm, { key: name, title: name, body: 'Sure?', confirmLabel: `Yes ${name}`, onConfirm() {}, onCancel() {} });
  let opener: Node | null = null;
  const button = createElement('button', { key: 'delete', ref: (n: unknown) => { opener = n as Node | null; } }, 'Delete');
  await act(async () => root.render(createElement('div', null, button)));
  opener!.focus();
  assert.equal(page.activeElement, opener);

  await act(async () => root.render(createElement('div', null, button, ask('First'))));
  assert.equal(label(page.activeElement), 'Yes First');
  // Answering the first question opens the second in the same step.
  await act(async () => root.render(createElement('div', null, button, ask('Second'))));
  assert.equal(label(page.activeElement), 'Yes Second');
  await act(async () => root.render(createElement('div', null, button)));
  assert.equal(page.activeElement, opener, 'the Delete button has the keyboard again');
});

test('on top: every dialog records itself, and the ones with no Tab handling of their own keep Tab inside while on top', () => {
  const ui = web('ui.tsx');
  assert.match(part(ui, 'Confirm'), /useLayer\(dialog, before, true, raise\)/);
  assert.match(part(ui, 'Confirm'), /isOnTop\(dialog\.current\) && onCancel\(\)/, 'Escape answers only the question on top');
  assert.match(part(ui, 'Drawer'), /useLayer\(shell, before\)/);
  assert.match(web('looks.tsx'), /useLayer\(dialog, before\)/);
  assert.match(web('looks.tsx'), /isOnTop\(dialog\.current\)\) \{ e\.stopPropagation\(\); close\(\);/);
  for (const [file, escape] of [['palette.tsx', /e\.key === 'Escape'\) \{ e\.stopPropagation\(\); onClose\(\);/], ['quickadd.tsx', /e\.key === 'Escape'\) \{ e\.stopPropagation\(\); onClose\(\);/], ['copy-button.tsx', /e\.key === 'Escape'\) \{ e\.stopPropagation\(\); onClose\(\);/]] as const) {
    const source = web(file);
    assert.match(source, /useLayer\(dialog/, `${file} is not recorded as a dialog`);
    assert.match(source, /useTabInside\(dialog/, `${file} lets Tab leave`);
    assert.match(source, /ref=\{dialog\}/, `${file} gives no element to record`);
    assert.match(source, escape, `${file} lets Escape reach the dialogs under it`);
  }
});

test('on top: the question about unsaved changes follows the stack too, so search opened over it is not hidden under it', () => {
  const guard = web('leave-guard.tsx');
  assert.match(guard, /ref=\{level\}[^>]*z-\[70\]/);
  assert.match(guard, /<Confirm [^>]*raise=\{level\}/);
  assert.match(web('ui.tsx'), /openLayer\(dialog\.current, before, raise\?\.current \?\? dialog\.current\)/);
});

test('on top: a question inside a wrapper has the wrapper raised, not itself', () => {
  const wrapper = new El(), question = new El();
  const close = openLayer(question, null, wrapper);
  assert.equal(wrapper.zIndex, '50');
  assert.equal(question.zIndex, '');
  close();
});
