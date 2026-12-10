// A task or document named on a roadmap phase opens that record, at project level and inside a component.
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

// Just enough of a page for React to draw a screen into.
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
  addEventListener() {} removeEventListener() {} focus() {} scrollIntoView() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Roadmap } = await import(planningFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);

/** One component, and one phase of it holding one task and one document. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const part = make('part', { name: 'Shed' });
  const phase = make('phase', { name: 'First version', part_id: part.id });
  const task = make('task', { name: 'Paint the door', phase_id: phase.id, part_id: part.id });
  const doc = make('doc', { name: 'Paint plan', phase_id: phase.id, part_id: part.id });
  return { store, project, part, task, doc };
}

/** Draws the Roadmap with the planner's real records and returns its links as text → address. */
async function links(t: TestContext, { store, project }: ReturnType<typeof setup>, partId: string | null) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (path.endsWith('/links')) return reply(store.links(project.id));
    assert.equal(path, '/api/entities');
    return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const base = partId ? `/p/${project.id}/n/${partId}` : '';
  const scope = { nodeId: partId, includeInside: false, ids: partId ? new Set([partId]) : null, base: base || `/p/${project.id}`, projectBase: `/p/${project.id}` };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ScopeContext.Provider, { value: scope },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Roadmap) })))))));
  await act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); });
  return new Map<string, Node_>((box.all() as Node_[]).filter((n) => n.nodeName === 'A').map((n) => [n.textContent, n]));
}

for (const inside of [false, true]) {
  test(`Roadmap: a phase's task and document open themselves (${inside ? 'inside a component' : 'whole project'})`, async (t) => {
    const data = setup();
    const found = await links(t, data, inside ? data.part.id : null);
    const base = inside ? `/p/${data.project.id}/n/${data.part.id}` : `/p/${data.project.id}`;
    assert.equal(found.get('Paint the door')?.attributes.href, `${base}/tasks?item=${data.task.id}`);
    assert.equal(found.get('📄 Paint plan')?.attributes.href, `${base}/docs?item=${data.doc.id}`);
    assert.match(found.get('Paint the door')!.attributes.class, /\btap-link\b/);
  });
}
