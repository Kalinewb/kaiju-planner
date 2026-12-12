// The New checklist dialog: each "Start from" choice builds the right checks, and each refusal is said plainly in a
// toast and creates nothing. The wording of the "could not create" failure is not pinned here.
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



type Seed = (store: Store, project: { id: string }, gate: { id: string }, shed: { id: string }) => Record<string, any> | void;
// What the page loads is read once, so everything a case needs is stored before the page is drawn.
async function show(t: TestContext, seed?: Seed) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const gate = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  const shed = store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed' } });
  const made = seed?.(store, project, gate, shed) ?? {};
  const realFetch = globalThis.fetch;
  const net = { posts: 0 };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method === 'POST') { net.posts++; return reply(store.create(JSON.parse(String(init.body))), 201); }
    const id = path.split('/')[3];
    if (init.method === 'PATCH') return reply(store.update(id, JSON.parse(String(init.body))));
    const q = Object.fromEntries(new URLSearchParams(query));
    if ('project' in q) { q.project_id = q.project; delete q.project; }
    return id ? reply({ entity: store.get(id) }) : reply(store.list(q));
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
  const view = {
    net, store, project, gate, shed, made,
    text: () => box.textContent as string,
    has: (name: string) => !!button(name),
    async press(name: string) { assert.ok(button(name), `no button “${name}”`); await act(async () => { props(button(name)).onClick({}); }); await settle(); },
    async type(id: string, value: string) { await act(async () => { props(all().find((n) => props(n)?.id === id)).onChange({ target: { value } }); }); },
    async choose(id: string, value: string) { await act(async () => { props(all().find((n) => n.nodeName === 'SELECT' && props(n).id === id)).onChange({ target: { value } }); }); },
    async startFrom(label: string) {
      const radio = all().find((n) => n.nodeName === 'INPUT' && props(n)?.name === 'tpl' && n.parentNode?.textContent.includes(label));
      assert.ok(radio, `no choice “${label}”`);
      await act(async () => { props(radio).onChange({}); });
    },
    checklists: () => store.list({ project_id: project.id, kind: 'qa' }),
    checks: (q: { data: Record<string, string> }) => (JSON.parse(q.data.items) as { text: string }[]).map((i) => i.text),
  };
  await view.press('New checklist');
  return view;
}

const FEATURE = 'The feature\'s acceptance criteria and requirements';
const DESIGN = 'The design pages of the component';
const RETEST = 'Issues marked "Fixed (needs retest)"';

test('Start from acceptance criteria: the criteria, then each requirement prefixed, and the new checklist is opened', async (t) => {
  const view = await show(t, (s, p, gate) => {
    s.create({ kind: 'feature', project_id: p.id, data: { name: 'Other', part_id: gate.id, acceptance: 'Not this one' } });
    return { feature: s.create({ kind: 'feature', project_id: p.id, data: { name: 'Lock', part_id: gate.id, acceptance: 'It locks\nIt unlocks', requirements: 'Works offline\nIs quiet' } }) };
  });
  const feature = view.made.feature;
  await view.type('qa-name', 'Gate lock');
  await view.choose('qn-feat', feature.id);
  await view.startFrom(FEATURE);
  await view.press('Create checklist');
  const made = view.checklists();
  assert.equal(made.length, 1);
  assert.deepEqual(view.checks(made[0]), ['It locks', 'It unlocks', 'Requirement: Works offline', 'Requirement: Is quiet']);
  assert.equal(made[0].data.feature_id, feature.id);
  // onCreated closed the form and opened the new checklist.
  assert.equal(view.has('Create checklist'), false);
  assert.match(view.text(), /Gate lock/);
  assert.match(view.text(), /Requirement: Works offline/);
});

test('Start from design pages: one check per control, from the chosen component\'s pages only', async (t) => {
  const els = (label: string) => JSON.stringify([{ id: 'e1', type: 'switch', props: { label } }]);
  const view = await show(t, (s, p, gate, shed) => {
    s.create({ kind: 'page', project_id: p.id, data: { name: 'Latch', part_id: gate.id, elements: els('Auto lock') } });
    s.create({ kind: 'page', project_id: p.id, data: { name: 'Rake', part_id: shed.id, elements: els('Sharpen') } });
  });
  await view.choose('qn-comp', view.gate.id);
  await view.startFrom(DESIGN);
  await view.press('Create checklist');
  const made = view.checklists();
  assert.equal(made.length, 1);
  const checks = view.checks(made[0]);
  assert.equal(checks.length, 2, 'the page itself, and its one control');
  assert.ok(checks.some((c) => c.startsWith('Page "Latch"')));
  assert.ok(checks.some((c) => c.startsWith('Latch > Auto lock')));
  assert.ok(checks.every((c) => !/Rake|Sharpen/.test(c)), 'the other component\'s page is left out');
  assert.equal(made[0].data.part_id, view.gate.id);
});

test('Start from issues waiting for a retest: only those issues, narrowed by the chosen component', async (t) => {
  const view = await show(t);
  const issue = (title: string, part: string, status = 'Fixed (needs retest)') => view.store.create({ kind: 'issue', project_id: view.project.id, status, data: { name: title, part_id: part } });
  issue('Latch sticks', view.gate.id);
  issue('Hinge squeaks', view.gate.id, 'Open');
  issue('Handle loose', view.shed.id);
  await view.choose('qn-comp', view.gate.id);
  await view.startFrom(RETEST);
  await view.press('Create checklist');
  let made = view.checklists();
  assert.equal(made.length, 1);
  assert.deepEqual(view.checks(made[0]), ['Retest: Latch sticks']);
  // With no component chosen, every issue waiting for a retest is taken.
  await view.press('New checklist');
  await view.startFrom(RETEST);
  await view.press('Create checklist');
  made = view.checklists();
  assert.equal(made.length, 2);
  const both = made.map((q) => view.checks(q).sort().join('|'));
  assert.ok(both.includes('Retest: Handle loose|Retest: Latch sticks'), both.join(' ; '));
});

const REFUSALS: { name: string; template: string; seed?: Seed; setup?: (v: Awaited<ReturnType<typeof show>>) => Promise<void> | void; says: RegExp }[] = [
  { name: 'no feature chosen', template: FEATURE, says: /Choose a feature first\./ },
  { name: 'a feature with no criteria', template: FEATURE, says: /That feature has no acceptance criteria or requirements yet\./,
    seed(st, p) { return { feature: st.create({ kind: 'feature', project_id: p.id, data: { name: 'Empty' } }) }; },
    async setup(v) { await v.choose('qn-feat', v.made.feature.id); } },
  { name: 'no component chosen', template: DESIGN, says: /Choose a component first\./ },
  { name: 'a component with no design pages', template: DESIGN, says: /That component has no design pages yet\./,
    async setup(v) { await v.choose('qn-comp', v.gate.id); } },
  { name: 'no issues waiting for a retest', template: RETEST, says: /No issues are waiting for a retest here\./,
    setup(v) { v.store.create({ kind: 'issue', project_id: v.project.id, status: 'Open', data: { name: 'Still open' } }); } },
];

for (const { name, template, seed, setup, says } of REFUSALS) {
  test(`New checklist refusal: ${name} is shown as a toast and creates nothing`, async (t) => {
    const view = await show(t, seed);
    await setup?.(view);
    await view.type('qa-name', 'Keep me');
    await view.startFrom(template);
    await view.press('Create checklist');
    assert.match(view.text(), says);
    assert.doesNotMatch(view.text(), /was not created/);
    assert.equal(view.checklists().length, 0);
    assert.equal(view.net.posts, 0, 'nothing was sent');
    assert.ok(view.has('Create checklist'), 'the form stays open to fix');
  });
}

test('New checklist: an empty name is named after the feature, or after the component', async (t) => {
  const view = await show(t, (s, p, gate) => ({ feature: s.create({ kind: 'feature', project_id: p.id, data: { name: 'Lock', part_id: gate.id, acceptance: 'It locks' } }) }));
  await view.choose('qn-feat', view.made.feature.id);
  await view.startFrom(FEATURE);
  await view.press('Create checklist');
  assert.deepEqual(view.checklists().map((q) => q.title), ['Test checklist: Lock']);
  await view.press('New checklist');
  await view.choose('qn-comp', view.shed.id);
  await view.press('Create checklist');
  assert.deepEqual(view.checklists().map((q) => q.title).sort(), ['Test checklist: Lock', 'Test checklist: Shed']);
});
