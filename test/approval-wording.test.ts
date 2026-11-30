// Kaiju asks for approval only where there is something to approve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { CATEGORY_LABEL } from '../shared/schema.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into, so its data can load as it does in a browser.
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
const projectsFile: string = '../web/src/pages-projects.tsx';
const { Overview, Projects } = await import(projectsFile);

/** A project that has, or has not, something to approve. It always has an open question and a fix to retest. */
function setup(drafts: boolean) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const decision = store.create({ kind: 'decision', project_id: project.id, data: { name: 'Which database?' }, flags: { name: 'clarify' } });
  const issue = store.create({ kind: 'issue', project_id: project.id, data: { name: 'Crash on start' } });
  store.setStatus(issue.id, 'Fixed (needs retest)');
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Dark mode' } });
  if (!drafts) for (const id of [project.id, decision.id, feature.id]) store.approve(id);
  return { store, project };
}

/** Draws a screen with the planner's real answers, and returns what is on it. */
async function show(t: { after(f: () => unknown): void }, screen: FunctionComponent, { store, project }: ReturnType<typeof setup>) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    const body = path === '/api/overview' ? store.list({ kind: 'project' }).map((p) => ({ project: p, summary: store.summary(p.id) }))
      : path.endsWith('/attention') ? store.attention(project.id)
      : [];
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(screen) }))))));
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  const nodes: any[] = box.all();
  return {
    text: box.textContent as string,
    labels: nodes.map((n) => n.attributes['aria-label']).filter(Boolean) as string[],
    buttons: nodes.filter((n) => n.nodeName === 'BUTTON').map((n) => n.textContent) as string[],
  };
}

test('needs you: with no drafts there is nothing about approving, and decisions and retests still show', async (t) => {
  const data = setup(false);
  assert.deepEqual(data.store.attention(data.project.id).drafts, []);
  const { text, labels, buttons } = await show(t, NeedsYou, data);
  // "Approved" alone may appear: it is the status of the decision.
  assert.doesNotMatch(text, /approve\b|approval|say no|tick|draft|selected/i);
  assert.deepEqual(labels.filter((l) => ['Search drafts', 'Type', 'Component'].includes(l)), []);
  assert.deepEqual(buttons, []);
  assert.match(text, /Everything waiting for your call\. Open decisions and questions come first\./);
  assert.match(text, /Decisions and questions \(1\).*Which database\?/);
  assert.match(text, /Fixes to retest \(1\).*Crash on start/);
});

test('needs you: with drafts the list, search, filters and approve bar are there', async (t) => {
  const data = setup(true);
  const count = data.store.attention(data.project.id).drafts.length;
  assert.ok(count > 0);
  const { text, labels, buttons } = await show(t, NeedsYou, data);
  assert.ok(text.includes(`Drafts to approve (${count})`));
  assert.match(text, /Approve what is right, say No to what you do not want/);
  for (const l of ['Search drafts', 'Type', 'Component', 'Approve Dark mode', 'Say no to Dark mode']) assert.ok(labels.includes(l), l);
  for (const b of ['Clear', 'Say no to selected', 'Approve selected']) assert.ok(buttons.includes(b), b);
  assert.match(text, /Decisions and questions \(1\)/);
  assert.match(text, /Fixes to retest \(1\)/);
});

for (const [name, screen] of [['Overview', Overview], ['My Projects', Projects]] as const) {
  test(`${name}: the number waiting for your OK is shown only when it is above zero`, async (t) => {
    const none = await show(t, screen, setup(false));
    assert.match(none.text, /Garden.*Features.*Done.*Open issues/);
    assert.doesNotMatch(none.text, /your OK|Approve them/);
    const one = await show(t, screen, setup(true));
    assert.match(one.text, /1Need your OK/);
    if (screen === Overview) assert.match(one.text, /1Features waiting for your OKApprove them in each project's Needs you/);
  });
}

test('the approval label does not claim that you were the one who approved', () => {
  assert.equal(CATEGORY_LABEL.approved, 'Approved');
});
