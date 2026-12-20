// A component's row on Needs you says which component it is inside, or nothing for a top-level one: never its own name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { rowPlace } from '../shared/needsPage.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw the screen and for its buttons to be pressed.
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
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);



const mk = () => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = (name: string, parent_id = '') => store.create({ kind: 'part', project_id: project.id, data: { name, ...(parent_id ? { parent_id } : {}) } });
  return { store, project, part };
};

test('needs component row: the place of a component is the one it is inside, and of a top-level one nothing', () => {
  const { store, project, part } = mk();
  const top = part('Beds'); const mid = part('Raised', top.id); const deep = part('Corners', mid.id);
  const parts = store.list({ project_id: project.id, kind: 'part' });
  const row = (e: { id: string; kind: string; data: Record<string, string> }) => store.attention(project.id).drafts.find((d) => d.id === e.id)!;
  assert.equal(rowPlace(parts, row(top)), '');
  assert.equal(rowPlace(parts, row(mid)), 'Beds');
  assert.equal(rowPlace(parts, row(deep)), 'Beds › Raised');
});

test('needs component row: other rows keep the whole path of their component, and none without one', () => {
  const { store, project, part } = mk();
  const top = part('Beds'); const mid = part('Raised', top.id);
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Water them', part_id: mid.id } });
  const loose = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Loose idea' } });
  const parts = store.list({ project_id: project.id, kind: 'part' });
  const drafts = store.attention(project.id).drafts;
  assert.equal(rowPlace(parts, drafts.find((d) => d.id === feature.id)!), 'Beds › Raised');
  assert.equal(rowPlace(parts, drafts.find((d) => d.id === loose.id)!), '');
});

test('needs component row: a component whose parent is not in the list has no place, and a loop cannot hang it', () => {
  const parts = [
    { id: 'a', title: 'A', data: { parent_id: 'b' } }, { id: 'b', title: 'B', data: { parent_id: 'a' } }, { id: 'c', title: 'C', data: { parent_id: 'gone' } },
  ] as never[];
  assert.equal(rowPlace(parts, { id: 'c', kind: 'part', part_id: 'c' }), '');
  assert.equal(rowPlace(parts, { id: 'a', kind: 'part', part_id: 'a' }), 'B');
});

/** Draws "Needs you" and returns the text under each draft's name, by name. */
async function show(t: { after(f: () => unknown): void }, store: Store, project: { id: string }) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path === '/api/entities') return new Response(JSON.stringify(store.list({ project_id: project.id, kind: 'part' })));
    return new Response('[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  return (name: string): string => {
    const button = box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
    assert.ok(button, `${name} is not on screen`);
    return (button.textContent as string).slice(name.length);
  };
}

test('needs component row: on screen a component shows the one it is inside, never its own name', async (t) => {
  const { store, project, part } = mk();
  const top = part('Beds'); const mid = part('Raised', top.id); part('Corners', mid.id);
  store.create({ kind: 'feature', project_id: project.id, data: { name: 'Water them', part_id: mid.id } });
  const under = await show(t, store, project);
  assert.equal(under('Beds'), 'Not approved yet');
  assert.equal(under('Raised'), 'Beds · Not approved yet');
  assert.equal(under('Corners'), 'Beds › Raised · Not approved yet');
  assert.equal(under('Water them'), 'Beds › Raised · Not approved yet');
});
