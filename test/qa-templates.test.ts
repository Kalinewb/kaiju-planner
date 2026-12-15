// Checks made from a template when a line is longer than a check may be: the line is split, never refused.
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

import { splitLongCheck } from '../shared/qa.ts';

const FEATURE = 'The feature\'s acceptance criteria and requirements';
const words = (parts: string[]) => parts.join(' ').split(/\s+/).filter(Boolean);

test('splitLongCheck: every word kept in order, each part at most 500 characters', () => {
  const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const parts = splitLongCheck(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length > 0 && p.length <= 500 && p === p.trim()));
  assert.deepEqual(words(parts), words([text]));
});

test('splitLongCheck: a single word longer than 500 is cut, losing nothing and not inside a surrogate pair', () => {
  const long = 'x'.repeat(1234);
  const parts = splitLongCheck(long);
  assert.ok(parts.every((p) => p.length <= 500));
  assert.equal(parts.join(''), long);
  const emoji = '😀'.repeat(700); // 1400 UTF-16 units; a cut at 500 is fine, at an odd place it would part a pair
  const e = splitLongCheck('a' + emoji);
  assert.ok(e.every((p) => p.length <= 500 && !/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p)));
  assert.equal(e.join(''), 'a' + emoji);
});

test('splitLongCheck: a text that fits is returned exactly as it is', () => {
  for (const t of ['', 'It locks', ' spaced  out ', 'y'.repeat(500)]) assert.deepEqual(splitLongCheck(t), [t]);
});

test('Create checklist with a 1200-character acceptance line saves a checklist holding the whole line', async (t) => {
  const line = Array.from({ length: 200 }, (_, i) => `step${i}`).join(' ').slice(0, 1200).replace(/\S+$/, 'end');
  assert.ok(line.length > 1000 && line.length <= 1200);
  const view = await show(t, (s, p, gate) => ({ feature: s.create({ kind: 'feature', project_id: p.id, data: { name: 'Lock', part_id: gate.id, acceptance: `${line}\nIt unlocks` } }) }));
  await view.choose('qn-feat', view.made.feature.id);
  await view.startFrom(FEATURE);
  await view.press('Create checklist');
  const made = view.checklists();
  assert.equal(made.length, 1);
  const checks = view.checks(made[0]);
  assert.ok(checks.length >= 3);
  assert.ok(checks.every((c) => c.length <= 500));
  assert.equal(checks.at(-1), 'It unlocks');
  assert.deepEqual(words(checks.slice(0, -1)), words([line]));
});
