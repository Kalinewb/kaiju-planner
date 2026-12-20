// A first-time user can jot down an idea without reporting a problem: Quick add offers "Idea",
// saves it as a new feature (never as an issue) and says so in one plain sentence.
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

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw Quick add into and for it to be used.
class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const quickFile: string = '../web/src/quickadd.tsx';
const { QuickAdd, QuickAddDialog } = await import(quickFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);

const NOTE = 'Your idea is saved as a new feature, so it is not counted as an open issue.';

/** Draws Quick add with the planner's real records. */
async function show(t: TestContext, props: { dialog?: boolean; kinds?: string[] } = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    assert.equal(path, '/api/entities');
    const body = init.method === 'POST' ? store.create(JSON.parse(String(init.body))) : store.list(Object.fromEntries(new URLSearchParams(query)));
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // toasts wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) { t.mock.timers.tick(10); await new Promise((done) => setImmediate(done)); } });
  const shown = props.dialog ? createElement(QuickAddDialog, { open: true, onClose: () => {} }) : createElement(QuickAdd, { kinds: props.kinds });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: shown }))))));
  await settle();
  const all = (): any[] => box.all();
  const reactProps = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const choices = () => all().filter((n) => n.attributes.role === 'radio');
  const input = () => all().find((n) => n.nodeName === 'INPUT');
  return {
    store, project, choices, input,
    text: () => box.textContent as string,
    notes: () => all().filter((n) => n.nodeName === 'P' && n.textContent === NOTE),
    describedBy: () => reactProps(input())['aria-describedby'] as string | undefined,
    submitLabel: () => all().filter((n) => n.nodeName === 'BUTTON').at(-1)!.textContent as string,
    async choose(name: string) {
      const choice = choices().find((n) => n.textContent === name);
      assert.ok(choice, `no choice "${name}"`);
      await act(async () => { reactProps(choice).onClick(); });
    },
    async add(title: string) {
      await act(async () => { reactProps(input()).onChange({ target: { value: title } }); });
      const form = all().find((n) => n.nodeName === 'FORM');
      await act(async () => { reactProps(form).onSubmit({ preventDefault() {} }); });
      await settle();
    },
  };
}

const places = [
  { where: 'the one-line form', props: {}, button: '+ Add idea' },
  { where: 'the one-line form on Features', props: { kinds: ['feature'] }, button: '+ Add idea' },
  { where: 'the dialog', props: { dialog: true }, button: 'Add idea' },
];

for (const { where, props, button } of places) {
  test(`idea in ${where}: it is offered first, explained once and saved as a new feature, not an issue`, async (t) => {
    const view = await show(t, props);
    if (view.choices().length) {
      assert.deepEqual(view.choices().map((n) => n.textContent), ['Idea', 'Issue', 'Task']);
      assert.equal(view.choices()[0].attributes['aria-checked'], 'true');
    }
    assert.equal(view.submitLabel(), button);
    assert.equal(view.notes().length, 1);
    assert.equal(view.describedBy(), view.notes()[0].attributes.id);
    await view.add('  Remind me to water the plants ');
    const saved = view.store.list({ project_id: view.project.id }).filter((e) => e.kind !== 'project');
    assert.deepEqual(saved.map((e) => [e.kind, e.status, e.title]), [['feature', 'Idea', 'Remind me to water the plants']]);
    assert.equal(saved[0].approved, null);
    const summary = view.store.summary(view.project.id);
    assert.equal(summary.issuesOpen, 0);
    assert.equal(summary.featuresIdeas, 1);
    assert.match(view.text(), /Added idea “Remind me to water the plants”\./);
  });
}

for (const { where, props } of [places[0], places[2]]) {
  test(`idea in ${where}: the sentence is only shown while Idea is chosen, and the other choices still work`, async (t) => {
    const view = await show(t, props);
    for (const [name, kind] of [['Issue', 'issue'], ['Task', 'task']]) {
      await view.choose(name);
      assert.equal(view.notes().length, 0);
      assert.equal(view.describedBy(), undefined);
      await view.add(`A ${kind}`);
      assert.deepEqual(view.store.list({ project_id: view.project.id, kind }).map((e) => e.title), [`A ${kind}`]);
    }
    assert.equal(view.store.list({ project_id: view.project.id, kind: 'feature' }).length, 0);
    await view.choose('Idea');
    assert.equal(view.notes().length, 1);
  });
}

test('idea: forms that cannot add ideas do not talk about them', async (t) => {
  const view = await show(t, { kinds: ['issue'] });
  // The form must really be drawn, so the checks below cannot pass on an empty screen.
  assert.match(view.text(), /\+ Add issue/);
  assert.ok(view.input(), `the form shows no input: ${view.text()}`);
  assert.ok(view.submitLabel(), `the form shows no button: ${view.text()}`);
  assert.equal(view.notes().length, 0);
  assert.doesNotMatch(view.text(), /idea/i);
});
