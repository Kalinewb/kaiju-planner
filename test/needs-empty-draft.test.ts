// An opened draft with nothing but a name says "No details yet." instead of showing a blank strip.
import test from 'node:test';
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


/** Draws "Needs you" with one draft feature that has the given fields, and opens it. */
async function openDraft(t: { after(f: () => unknown): void }, data: Record<string, string>) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const draft = store.create({ kind: 'feature', project_id: project.id, data });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path === `/api/entities/${draft.id}`) return new Response(JSON.stringify({ entity: store.get(draft.id), revisions: [], referencedBy: [] }));
    return new Response('[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 0)));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const button = box.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent.startsWith(String(data.name)));
  assert.ok(button, 'the draft is not on screen');
  const props = button[Object.keys(button).find((k: string) => k.startsWith('__reactProps'))!];
  await act(async () => { props.onClick(); });
  await settle();
  return { text: () => box.textContent as string, dl: () => box.all().find((n: any) => n.nodeName === 'DL') };
}

test('needs empty draft: a draft with only a name says "No details yet."', async (t) => {
  const s = await openDraft(t, { name: 'Only a name' });
  assert.ok(s.dl(), 'the opened draft shows no details strip');
  assert.ok(s.text().includes('No details yet.'), s.text());
});

test('needs empty draft: a draft with a description lists it and does not say "No details yet."', async (t) => {
  const s = await openDraft(t, { name: 'Has text', description: 'Water the beds' });
  assert.match(s.text(), /Description: Water the beds/);
  assert.ok(!s.text().includes('No details yet.'), s.text());
});
