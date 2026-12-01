// The Features page offers one obvious way to add a feature, the one-line field, with a single quiet
// link beside it to the guided questions. The addresses of both sets of questions keep working.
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

// Just enough of a page for React to draw a screen into and for it to be used.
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

const featuresFile: string = '../web/src/features.tsx';
const { FeaturesPage, FeatureWizard } = await import(featuresFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);

/** Opens an address in a project, or in one of its components, with the planner's real records. */
async function open(t: TestContext, { component = false, at = 'features', features = [] as string[] } = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed' } });
  for (const name of features) store.create({ kind: 'feature', project_id: project.id, data: { name, part_id: part.id } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    assert.equal(path, '/api/entities');
    assert.ok(!init.method || init.method === 'GET', `unexpected change ${url}`);
    return new Response(JSON.stringify(store.list(Object.fromEntries(new URLSearchParams(query)))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const projectBase = `/p/${project.id}`;
  const base = component ? `${projectBase}/n/${part.id}` : projectBase;
  const scope = { nodeId: component ? part.id : null, includeInside: false, ids: null, base, projectBase };
  const routes = createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
    createElement(Route, { path: `${base}/features`, element: createElement(FeaturesPage) }),
    createElement(Route, { path: `${base}/features/new`, element: createElement(FeatureWizard) }),
    createElement(Route, { path: `${base}/features/future`, element: createElement(FeatureWizard, { future: true }) })));
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [`${base}/${at}`] },
    createElement(ScopeContext.Provider, { value: scope }, routes))));
  await act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); });
  const all = (): any[] => box.all();
  const named = (name: string) => all().filter((n) => n.nodeName === name);
  return { base, part, all, named, text: () => box.textContent as string, props: (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!] };
}

for (const component of [false, true]) {
  const where = component ? 'a component' : 'a project';
  test(`one way to add a feature: in ${where}, the one-line field has one quiet link to the guided questions`, async (t) => {
    const view = await open(t, { component, features: ['Water the plants'] });
    // The only buttons and fields for adding are the one-line form's.
    assert.deepEqual(view.named('BUTTON').map((n) => n.textContent), ['+ Add idea']);
    assert.equal(view.all().filter((n) => n.attributes['aria-label'] === 'New idea title').length, 1);
    assert.doesNotMatch(view.text(), /Plan a future feature|Describe a new feature/);
    const adding = view.named('A').filter((n) => /\/features\/(new|future)$/.test(n.attributes.href));
    assert.deepEqual(adding.map((n) => [n.textContent, n.attributes.href]), [['Describe it step by step', `${view.base}/features/new`]]);
    const [link] = adding;
    const form = view.named('FORM')[0];
    assert.equal(link.parentNode, form.parentNode, 'the link sits beside the field');
    const classes = String(view.props(link).className).split(' ');
    assert.ok(classes.includes('tap-link'), 'a 44px tap area on touch screens');
    assert.ok(String(view.props(link.parentNode).className).split(' ').includes('flex-wrap'), 'it moves under the field on a narrow screen');
  });
}

test('one way to add a feature: an empty list points to the one-line field', async (t) => {
  const view = await open(t);
  assert.match(view.text(), /No features yet\. Type your first idea above and press \+ Add idea\./);
});

for (const component of [false, true]) {
  for (const [at, heading] of [['features/new', 'Describe a new feature'], ['features/future', 'Plan a future feature']]) {
    test(`one way to add a feature: ${at} still opens its questions in ${component ? 'a component' : 'a project'}`, async (t) => {
      const view = await open(t, { component, at });
      // Inside a component its name is the one h1, so the question page's title is a second-level heading.
      assert.deepEqual(view.named('H1').map((n) => n.textContent), component ? [] : [heading]);
      assert.deepEqual(view.all().filter((n) => n.attributes.role === 'heading' && n.attributes['aria-level'] === '2').map((n) => n.textContent), component ? [heading] : []);
      assert.match(view.text(), /Step 1 of /);
    });
  }
}

test('one way to add a feature: the app still serves both addresses for projects and components', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.equal(app.split('<Route path="features/new" element={<FeatureWizard />} />').length - 1, 2);
  assert.equal(app.split('<Route path="features/future" element={<FeatureWizard future />} />').length - 1, 2);
});
