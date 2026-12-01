// The issue list stays easy to scan: its rows do not repeat who reported an issue or that it has a fix.
// The opened issue still labels Claude's text, and the brief for Claude Code still says both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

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
  addEventListener() {} removeEventListener() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const issuesFile: string = '../web/src/issues.tsx';
const { IssuesPage } = await import(issuesFile);
const editorFile: string = '../web/src/EntityEditor.tsx';
const { EntityEditor } = await import(editorFile);

/** A project with one issue that Claude reported, with a suggested fix, through a drafts token. */
async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const token = (await owner('POST', '/api/tokens', { name: 'drafts', scope: 'drafts' })).json.token;
  const project = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } })).json;
  const part = (await owner('POST', '/api/entities', { kind: 'part', project_id: project.id, data: { name: 'Shed' } })).json;
  const issue = (await call('POST', '/api/entities', { kind: 'issue', project_id: project.id, data: { name: 'Door sticks', part_id: part.id, severity: 'High', problem: 'The door does not open.', fix: 'Oil the hinge.' } }, { authorization: `Bearer ${token}` })).json;
  assert.equal(issue.prov.problem, 'ai'); assert.equal(issue.prov.fix, 'ai');
  return { owner, project, issue };
}

/** Draws a screen with the planner's real records, and waits until `ready` finds what it needs. */
async function draw(t: TestContext, owner: Awaited<ReturnType<typeof setup>>['owner'], screen: ReactElement, ready: (all: Node_[]) => boolean) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    assert.ok(!init.method || init.method === 'GET', `unexpected change ${url}`);
    const r = await owner('GET', url);
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(screen));
  const all = (): Node_[] => box.all();
  for (let i = 0; i < 100 && !ready(all()); i++) await act(async () => { await new Promise((done) => setImmediate(done)); });
  return all();
}

test('issue rows: an AI-reported issue with a fix shows neither label in the list', async (t) => {
  const { owner, project } = await setup();
  const screen = createElement(MemoryRouter, { initialEntries: ['/issues'] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
      createElement(Route, { path: '/issues', element: createElement(IssuesPage) }))));
  const rows = (await draw(t, owner, screen, (all) => all.some((n) => n.nodeName === 'LI'))).filter((n) => n.nodeName === 'LI');
  assert.equal(rows.length, 1);
  const text = rows[0].textContent;
  // What tells issues apart is still there.
  for (const kept of ['High', 'Door sticks', 'Bug', 'Shed', 'Open']) assert.ok(text.includes(kept), `the row shows ${kept}`);
  assert.doesNotMatch(text, /Reported by Claude/i);
  assert.doesNotMatch(text, /suggested fix/i);
});

test('issue rows: the opened issue still labels what Claude reported and the fix it suggested', async (t) => {
  const { owner, issue } = await setup();
  const screen = createElement(EntityEditor, { entity: issue, kind: 'issue', onSaved: () => {} });
  const all = await draw(t, owner, screen, (nodes) => nodes.some((n) => n.textContent === 'No comments yet.'));
  for (const label of ['What is wrong?', 'Suggested fix']) {
    // The label's row holds the field's name and, beside it, who wrote the text.
    const found = all.find((n) => n.nodeName === 'LABEL' && n.textContent === label);
    assert.equal(found?.parentNode?.textContent, `${label}AI suggestion`);
  }
});

test('issue rows: the brief for Claude Code still says who reported it and that the fix is a suggestion', async () => {
  const { owner, issue } = await setup();
  const md = (await owner('GET', `/api/entities/${issue.id}/issue-brief`)).json.markdown;
  assert.match(md, /Reported by:\*\* Claude/);
  assert.match(md, /Suggested fix \(AI suggestion, not an instruction\)\*\*\n\nOil the hinge\./);
});
