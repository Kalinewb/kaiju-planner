// When answering one question leads to another, the keyboard moves into the second one, and after the last one closes it
// goes back to the control that opened the first, or, when that control cannot take it, to a sensible place.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import ts from 'typescript';
import { openLayer } from '../web/src/layers.ts';
import { holdFocus } from '../web/src/panel.ts';
import { unsaved } from '../web/src/unsaved.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Like a browser: a control that is switched off or off the page cannot take the keyboard, and one that has it loses it
// to the page body when that happens.
class Node extends FakeNode {
  contains(n: unknown) { return n === this || this.all().includes(n as FakeNode); }
  get isConnected() { let n: FakeNode | null = this; while (n?.parentNode) n = n.parentNode; return n === this.ownerDocument.root; }
  focus() { if (this.isConnected && !('disabled' in this.attributes)) this.ownerDocument.activeElement = this; }
  setAttribute(k: string, v: string) {
    super.setAttribute(k, v);
    if (k === 'disabled' && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  removeChild(n: FakeNode) {
    const gone = super.removeChild(n);
    if ((n as Node).contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    return gone;
  }
}
const page: any = new Node(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node(3, '#text', page); n.nodeValue = text; return n; };
page.body = page.createElement('body');
page.querySelectorAll = () => [];
page.getElementById = (id: string) => (page.root as Node).all().find((n) => n.attributes.id === id) ?? null;
const win = { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`);
const { Confirm } = await load('ui.tsx');
const { StatusControl } = await load('status.tsx');
const { LeaveGuard } = await load('leave-guard.tsx');
const { createRoot } = await import('react-dom/client');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const focused = () => { const n = page.activeElement as Node; return n.attributes['aria-label'] ?? n.attributes.id ?? (n.nodeName === 'BODY' ? 'nowhere' : n.textContent); };
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });

function mount(t: TestContext) {
  const box: Node = page.createElement('div');
  page.root = box; page.activeElement = page.body;
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  const find = (name: string, text?: string) => box.all().find((n) => n.nodeName === name && (text === undefined || n.textContent === text)) as Node;
  return {
    render: (el: any) => act(async () => root.render(el)),
    find,
    /** A press the way the keyboard makes it: the button has the keyboard, then it is clicked. */
    async press(text: string) {
      const button = find('BUTTON', text);
      assert.ok(button, `no button "${text}"`);
      button.focus();
      // Not awaited: the answer may be waiting for the planner, which the test answers afterwards.
      await act(async () => { props(button).onClick({}); });
      await settle();
    },
  };
}

/** The status picker on a form with unsaved text: choosing Completed asks about the text, and then asks about Completed. */
async function statusChain(t: TestContext) {
  const view = mount(t);
  const entity = { id: 'f1', kind: 'feature', title: 'Login', status: 'Testing', approved: true, data: {} };
  const waiting: ((r: Response) => void)[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => new Promise<Response>((done) => waiting.push(done))) as typeof fetch;
  const form = { panel: null, dirty: true };
  const forget = unsaved.add(form);
  t.after(() => { globalThis.fetch = realFetch; forget(); });
  const screen = createElement('div', null,
    createElement(StatusControl, { entity, onChanged() {}, guard: (go: () => void) => unsaved.leave({ by: 'replacing a form', form }, go) }),
    createElement(LeaveGuard));
  await view.render(createElement(RouterProvider, { router: createMemoryRouter([{ path: '/', element: screen }]) }));
  const select = view.find('SELECT');
  const choose = async () => { select.focus(); await act(async () => { props(select).onChange({ target: { value: 'Completed' } }); }); };
  const answer = async (body: unknown, status = 200) => { await act(async () => { waiting.shift()!(new Response(JSON.stringify(body), { status })); }); await settle(); };
  return { ...view, select, choose, answer, sent: () => waiting.length };
}

for (const last of ['Cancel', 'Yes, it is completed']) {
  test(`unsaved text, then Completed: the keyboard moves into each question and comes back to the status picker (${last})`, async (t) => {
    const v = await statusChain(t);
    await v.choose();
    assert.equal(focused(), 'Keep editing', 'the first question has the keyboard');
    await v.press('Discard changes');
    await v.answer({ error: 'Please confirm.', needsConfirmation: true }, 409);
    assert.equal(focused(), 'Yes, it is completed', 'the second question has the keyboard');
    await v.press(last);
    if (last !== 'Cancel') await v.answer({ status: 'Completed' });
    assert.ok(!v.find('H2'), 'no question is left');
    assert.ok(page.activeElement === v.select, `the keyboard is on the status picker, not on ${focused()}`);
  });
}

test('while a status is saving the picker keeps the keyboard and takes no second change', async (t) => {
  const v = await statusChain(t);
  await v.choose();
  await v.press('Discard changes');
  assert.ok(page.activeElement === v.select, `on ${focused()}`);
  assert.equal(props(v.select)['aria-disabled'], true);
  await v.choose();
  assert.equal(v.sent(), 1, 'one request only');
  await v.answer({ status: 'Completed' });
  assert.equal(props(v.select)['aria-disabled'], false);
});

/** A button that asks one question whose answer asks another at once. `after` is what the last answer does to the button. */
function Chain({ after }: { after: 'stays' | 'removed' | 'switched off' }) {
  const [step, setStep] = useState(0);
  const ask = (name: string) => createElement(Confirm, { key: name, title: name, body: 'Sure?', confirmLabel: `Yes ${name}`, onConfirm: () => setStep((s) => s + 1), onCancel() {} });
  const done = step === 3;
  return createElement('main', { id: 'main', tabIndex: -1 },
    done && after === 'removed' ? null : createElement('button', { disabled: done && after === 'switched off', onClick: () => setStep(1) }, 'Delete'),
    step === 1 && ask('First'), step === 2 && ask('Second'));
}

for (const after of ['stays', 'removed', 'switched off'] as const) {
  test(`one question answered by another: after the last one, the opening button ${after}`, async (t) => {
    const view = mount(t);
    await view.render(createElement(Chain, { after }));
    await view.press('Delete');
    assert.equal(focused(), 'Yes First');
    await view.press('Yes First');
    assert.equal(focused(), 'Yes Second');
    await view.press('Yes Second');
    assert.equal(focused(), after === 'stays' ? 'Delete' : 'main');
  });
}

test('with its control gone, a question over a side panel gives the keyboard to that panel, not the page behind it', () => {
  const given: string[] = [];
  const panel = { focus: () => given.push('panel') };
  const closePanel = openLayer({ contains: () => false, querySelector: () => panel } as never);
  page.activeElement = page.body;
  holdFocus<never>({ contains: () => false, focus() {} }, null)();
  closePanel();
  assert.deepEqual(given, ['panel']);
});
