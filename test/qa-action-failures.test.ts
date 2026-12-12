// Reporting an issue from a failed check, and creating a checklist, say plainly when they fail: what happened, and
// what to do next. What was typed stays, and the success messages are unchanged.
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

// Just enough of a page for React to draw a screen into and for its buttons to be pressed.
const scrolled: unknown[] = [];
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
  scrollIntoView() { scrolled.push(this); }
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);


const GONE = /cannot be reached/;
type Fail = null | 'offline' | { status: number; error: string };

async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Lock' } });
  const qa = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Release check', items: JSON.stringify([{ id: 'a', text: 'Opens', state: 'fail', note: 'Stuck on a spinner' }]) } });
  const net = { fail: null as Fail, posts: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method === 'POST') {
      net.posts++;
      if (net.fail === 'offline') throw new TypeError('fetch failed');
      if (net.fail) return reply({ error: net.fail.error }, net.fail.status);
      return reply(store.create(JSON.parse(String(init.body))), 201);
    }
    const id = path.split('/')[3];
    if (init.method === 'PATCH') return reply(store.update(id, JSON.parse(String(init.body))));
    return id ? reply({ entity: store.get(id) }) : reply(store.list(Object.fromEntries(new URLSearchParams(query))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  return {
    net, store, project, feature, qa,
    text: () => box.textContent as string,
    has: (name: string) => !!button(name),
    usable: (name: string) => !!button(name) && !props(button(name)).disabled,
    value: (id: string) => props(all().find((n) => props(n)?.id === id)).value as string,
    async press(name: string) { assert.ok(button(name), `no button “${name}”`); await act(async () => { props(button(name)).onClick({}); }); await settle(); },
    async type(id: string, value: string) { await act(async () => { props(all().find((n) => props(n)?.id === id)).onChange({ target: { value } }); }); },
    async choose(id: string, value: string) { await act(async () => { props(all().find((n) => n.nodeName === 'SELECT' && props(n).id === id)).onChange({ target: { value } }); }); },
    async template(key: 'blank' | 'acceptance') { const radios = all().filter((n) => n.nodeName === 'INPUT' && props(n)?.name === 'tpl'); await act(async () => { props(radios[key === 'blank' ? 0 : 1]).onChange({}); }); },
    issues: () => store.list({ project_id: project.id, kind: 'issue' }),
    checklists: () => store.list({ project_id: project.id, kind: 'qa' }),
  };
}

const FAILS: { name: string; fail: Fail; says: RegExp; next: RegExp }[] = [
  { name: 'offline', fail: 'offline', says: GONE, next: /Check your connection, then press “\w+ [a-z]+” again/ },
  { name: 'refused', fail: { status: 422, error: 'That name is not allowed' }, says: /That name is not allowed\./, next: /Fix that, then press “\w+ [a-z]+” again/ },
  { name: 'a server error', fail: { status: 503, error: 'The planner is busy. Try again.' }, says: /The planner is busy\. Try again\./, next: /Wait a moment, then press “\w+ [a-z]+” again/ },
];

for (const { name, fail, says, next } of FAILS) {
  test(`QA report: when ${name}, the toast says the issue was not created and what to do, and the check stays`, async (t) => {
    const view = await show(t);
    view.net.fail = fail;
    await view.press('Report issue');
    assert.match(view.text(), /The issue was not created\./);
    assert.match(view.text(), says);
    assert.match(view.text(), next);
    assert.match(view.text(), /press “Report issue” again/);
    assert.doesNotMatch(view.text(), /fetch failed|TypeError|Created issue/);
    assert.equal(view.issues().length, 0);
    assert.ok(view.usable('Report issue'), 'can be pressed again');
    assert.equal(JSON.parse(view.store.get(view.qa.id).data.items)[0].note, 'Stuck on a spinner', 'the check is not marked as reported');
    assert.match(view.text(), /Stuck on a spinner|Opens/);
    // Pressing again once it works creates the issue and says so, as before.
    view.net.fail = null;
    await view.press('Report issue');
    assert.match(view.text(), /Created issue "Opens"/);
    assert.equal(view.issues().length, 1);
  });

  test(`QA new checklist: when ${name}, the toast says the checklist was not created and what to do, and what was typed stays`, async (t) => {
    const view = await show(t);
    await view.press('New checklist');
    await view.type('qa-name', 'Garden gate');
    await view.choose('qn-feat', view.feature.id);
    view.net.fail = fail;
    await view.press('Create checklist');
    assert.match(view.text(), /The checklist was not created\./);
    assert.match(view.text(), says);
    assert.match(view.text(), next);
    assert.match(view.text(), /press “Create checklist” again/);
    assert.doesNotMatch(view.text(), /fetch failed|TypeError/);
    assert.equal(view.checklists().length, 1, 'nothing new was made');
    assert.equal(view.value('qa-name'), 'Garden gate');
    assert.equal(view.value('qn-feat'), view.feature.id);
    assert.ok(view.usable('Create checklist'), 'can be pressed again');
    view.net.fail = null;
    await view.press('Create checklist');
    assert.deepEqual(view.checklists().map((q) => q.title).sort(), ['Garden gate', 'Release check']);
  });
}

test('QA new checklist: a reason you can fix on the form is still shown as it is, and nothing is sent', async (t) => {
  const view = await show(t);
  await view.press('New checklist');
  await view.type('qa-name', 'Garden gate');
  await view.template('acceptance');
  await view.press('Create checklist');
  assert.match(view.text(), /Choose a feature first\./);
  await view.choose('qn-feat', view.feature.id);
  await view.press('Create checklist');
  assert.match(view.text(), /That feature has no acceptance criteria or requirements yet\./);
  assert.doesNotMatch(view.text(), /was not created/);
  assert.equal(view.net.posts, 0);
  assert.equal(view.value('qa-name'), 'Garden gate');
});
