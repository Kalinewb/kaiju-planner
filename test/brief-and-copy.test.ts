// A saved brief reopens as it was, a copied page keeps its settings, and a key binding's clash message is drawn.
// The feature page and the designer are drawn by React into just enough of a page to press their buttons,
// and they talk to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { FunctionComponent, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { newEl } from '../shared/uikit.ts';
import { api } from '../web/src/api.ts';
import { briefSummary, openSavedBrief } from '../web/src/saved-brief.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { FeatureDetail, unclearSummary } = await load('../web/src/features.tsx');
const { DesignPage, PagePreview } = await load('../web/src/designer.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');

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
  contains(n: Node_) { return n === this || this.all().includes(n); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };

/** A real, logged-in server with one project and component, which the web app's requests go to. */
async function server(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const part = await api.create({ kind: 'part', project_id: project.id, data: { name: 'AirPods' } });
  return { app, from, project, part };
}

/** Draws one page of the app at an address, inside the project, and lets you use it. */
async function open(t: T, project: object, nodeId: string | null, route: string, at: string, page: FunctionComponent) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: route, element: createElement(Fragment, null, createElement(page), createElement(ToastHost)) }] }], { initialEntries: [at] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  let drawn = true;
  const close = async () => { if (drawn) { drawn = false; await act(async () => root.unmount()); } };
  t.after(close);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) {
      const n = box.all().find(what); if (n) return n;
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {}, stopPropagation() {} };
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  return {
    find, props, close, text: () => box.textContent as string,
    press: async (label: string, inside: (n: any) => boolean = button(label)) => { const n = await find(inside); await act(async () => props(n).onClick(event)); },
    choose: async (label: string, value: string) => { const n = await find((x) => x.attributes['aria-label'] === label); await act(async () => props(n).onChange({ target: { value } })); },
  };
}

/** Generates and saves a brief on the feature page, leaves, comes back and presses "Open". */
async function saveAndReopen(t: T, how: 'Save draft' | 'Approve this brief', ready: boolean) {
  const { project } = await server(t);
  const feature = await api.create({ kind: 'feature', project_id: project.id, data: { name: 'Alerts', description: 'Tell me', expected_result: 'I know', requirements: 'Send an email', acceptance: 'It arrives', testing_plan: 'Send one' } });
  if (ready) { await api.approve(project.id); await api.approve(feature.id); }
  const made = await api.brief(feature.id);
  const first = await open(t, project, null, '/features/:fid', `/features/${feature.id}`, FeatureDetail);
  await first.press('Generate brief');
  await first.press(how);
  await first.find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Open');
  await first.close();
  const again = await open(t, project, null, '/features/:fid', `/features/${feature.id}`, FeatureDetail);
  await again.press('Open');
  await again.find((n) => n.attributes.id === 'brief-text');
  return { made, again };
}

test('an unfinished brief reopens as not complete, with its own open questions', async (t) => {
  const { made, again } = await saveAndReopen(t, 'Save draft', false);
  assert.equal(made.complete, false);
  assert.ok(made.questions.length > 0);
  assert.ok(again.text().includes(`Not complete: ${made.questions.length === 1 ? '1 question needs' : `${made.questions.length} questions need`} answers first.`));
  for (const q of made.questions) await again.find((n) => n.nodeName === 'LI' && n.textContent === q);
  assert.doesNotMatch(again.text(), /No open questions were found/);
});

test('a complete brief reopens as complete, also after approval', async (t) => {
  const { made, again } = await saveAndReopen(t, 'Approve this brief', true);
  assert.equal(made.complete, true);
  assert.match(again.text(), /No open questions were found in the approved information\./);
  assert.doesNotMatch(again.text(), /Not complete|may not be complete/);
});

test('a brief saved before this change still opens, without claiming to be complete', async (t) => {
  const { project } = await server(t);
  const feature = await api.create({ kind: 'feature', project_id: project.id, data: { name: 'Alerts' } });
  await api.create({ kind: 'brief', project_id: project.id, data: { name: 'Old brief', text: '# An older brief', source_id: feature.id } });
  const page = await open(t, project, null, '/features/:fid', `/features/${feature.id}`, FeatureDetail);
  await page.press('Open');
  const box = await page.find((n) => n.attributes.id === 'brief-text');
  assert.equal(page.props(box).value, '# An older brief');
  assert.match(page.text(), /may not be complete\. Press "Regenerate"/);
  assert.doesNotMatch(page.text(), /No open questions were found/);
  // Saving it again must not turn "not known" into an answer.
  await page.press('Save draft');
  await page.find((n) => n.textContent === 'Draft saved.');
  for (const b of await api.list({ project: project.id, kind: 'brief' })) assert.equal(openSavedBrief(b.data).complete, null);
});

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  const may = scope === 'admin' || scope === 'full';
  test(`power level "${scope}" ${may ? 'may' : 'may not'} say a saved brief is complete, or change it`, async (t) => {
    const { app, from, project } = await server(t);
    const made = await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'bot', scope }) });
    const { token } = await made.json() as { token: string };
    // An older brief (nothing saved about questions, one field empty) and one an admin token wrote.
    const old = await api.create({ kind: 'brief', project_id: project.id, data: { name: 'Old brief', text: '# Older' } });
    const admin = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'writer', scope: 'admin' }) })).json() as { token: string };
    const send = (key: string, method: string, path: string, body: unknown) => app.request(path, { method, headers: { ...from, 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    const theirs = await (await send(admin.token, 'POST', '/api/entities', { kind: 'brief', project_id: project.id, data: { name: 'Agent brief', text: '# Agent', complete: 'yes', questions: '[]' } })).json() as { id: string };

    for (const [id, data] of [[old.id, { complete: 'yes' }], [old.id, { questions: '[]' }], [old.id, { source_id: 'x' }], [theirs.id, { text: '# Changed' }]] as const) {
      const before = (await api.get(id)).entity.data;
      const r = await send(token, 'PATCH', `/api/entities/${id}`, { data });
      const reply = await r.json() as { error?: string; needs_scope?: string };
      if (may) {
        assert.equal(r.status, 200, reply.error);
        assert.deepEqual((await api.get(id)).entity.data, { ...before, ...data });
      } else {
        assert.equal(r.status, 403);
        assert.equal(reply.needs_scope, 'admin');
        assert.ok(reply.error!.includes(`"admin" or "full" token; this one is "${scope}"`), reply.error);
        assert.deepEqual((await api.get(id)).entity.data, before);
      }
    }
    const create = await send(token, 'POST', '/api/entities', { kind: 'brief', project_id: project.id, data: { name: 'New', complete: 'yes' } });
    assert.equal(create.status, may ? 201 : 403);
    assert.equal(openSavedBrief((await api.get(old.id)).entity.data).complete, may ? true : null);
  });
}

test('damaged saved questions never make a brief look complete', () => {
  for (const questions of ['', 'nope', '{}', '[1]']) {
    const b = openSavedBrief({ text: 'x', complete: 'no', questions });
    assert.equal(b.complete, false);
    assert.match(briefSummary(b), /^Not complete: some questions need answers first/);
  }
});

const settings = { width: '423', height: '300', surface: 'Notch panel', samples: 'faces=3, user=anna' };

test('"Duplicate page" and "Copy page to component" keep the width, height, surface and sample values', async (t) => {
  const { project, part } = await server(t);
  const other = await api.create({ kind: 'part', project_id: project.id, data: { name: 'Notch' } });
  await api.create({ kind: 'page', project_id: project.id, data: { name: 'Main', part_id: part.id, elements: '[]', ...settings } });
  const page = await open(t, project, part.id, '/design', '/design', DesignPage);
  const copies = async () => (await api.list({ project: project.id, kind: 'page' })).slice(1);
  const kept = ({ data: { width, height, surface, samples } }: { data: Record<string, string> }) => ({ width, height, surface, samples });

  await page.press('Page ▾');
  await page.press('Duplicate page');
  await page.find((n) => n.textContent === 'Page duplicated.');
  await page.press('Page ▾');
  await page.choose('Copy this page to another component', other.id);
  await page.find((n) => n.textContent === 'Page copied.');

  const made = await copies();
  assert.deepEqual(made.map((p) => p.data.part_id), [part.id, other.id]);
  assert.deepEqual(made.map(kept), [settings, settings]);
});

test('a key binding clash message is drawn in the preview', () => {
  const preview = (clash: string) => {
    const key = newEl('keybind'); key.props = { ...key.props, label: 'Open', clash };
    return renderToStaticMarkup(createElement(PagePreview, { els: [key] }));
  };
  assert.match(preview('Already used by Search'), />Already used by Search<\/div>/);
  assert.doesNotMatch(preview(''), /Already used|overflow-wrap:anywhere/);
});

test('the brief status and the feature questions use real singular and plural words', () => {
  const shown = (n: number) => briefSummary({ markdown: '', complete: false, questions: Array.from({ length: n }, (_, i) => `Q${i}?`) });
  assert.equal(shown(1), 'Not complete: 1 question needs answers first.');
  assert.equal(shown(2), 'Not complete: 2 questions need answers first.');
  assert.equal(unclearSummary(1), '1 thing is still unclear.');
  assert.equal(unclearSummary(3), '3 things are still unclear.');
});
