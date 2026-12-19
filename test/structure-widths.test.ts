// Structure table: one very long component name must not squeeze the other columns. The name cell is capped and cut with
// an ellipsis (the full name is its title), and short values such as the status and "never checked" stay on one line.
// The page talks to a real server and draws the real table.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
const win = { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
// The page remembers its view; this person last chose the table.
const saved: Record<string, string> = { 'kaiju-structure-view': 'table' };
const storage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => { saved[k] = v; }, removeItem: (k: string) => { delete saved[k]; } };
Object.assign(globalThis, { document: page, window: win, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });

const { Structure } = await import('../web/src/structure.tsx');

const LONG = 'Extremely-long-component-name-'.repeat(3).slice(0, 90);

async function table(t: TestContext) {
  assert.equal(LONG.length, 90);
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  for (const name of ['Server', LONG, 'Web app']) store.create({ kind: 'part', project_id: project.id, data: { name } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project } }), children: [{ path: '/', element: createElement(Structure) }] }]);
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = screenSettler(box, { quietMs: 100 });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();

  const grid = box.all().find((n) => n.nodeName === 'TABLE');
  assert.ok(grid, `the table is on screen: ${box.textContent}`);
  const headings = grid.all().filter((n) => n.nodeName === 'TH').map((n) => n.textContent);
  const bodyRows = grid.all().filter((n) => n.nodeName === 'TR' && n.all().some((c) => c.nodeName === 'TD'));
  const cells = (row: FakeNode) => row.all().filter((n) => n.nodeName === 'TD' && n.parentNode === row);
  const rowOf = (name: string) => bodyRows.find((r) => r.all().some((n) => n.nodeName === 'A' && n.textContent === name))!;
  const cell = (name: string, heading: string) => cells(rowOf(name))[headings.indexOf(heading)]!;
  return { grid, headings, bodyRows, rowOf, cell, cells };
}
const classes = (n: FakeNode) => (n.attributes.class ?? '').split(/\s+/);

test('structure widths: a 90-character name sits in a capped cell, cut with an ellipsis, with the full name as its title', async (t) => {
  const ui = await table(t);
  assert.equal(ui.bodyRows.length, 3);
  assert.equal(ui.headings[0], 'Component');
  const name = ui.cells(ui.rowOf(LONG))[0]!;
  assert.ok(classes(name).some((c) => /^max-w-/.test(c)), `the name cell has a largest width: ${classes(name)}`);
  const link = name.all().find((n) => n.nodeName === 'A' && n.textContent === LONG);
  assert.ok(link, 'the name is a link');
  assert.ok(classes(link).includes('truncate'), 'a long name is cut with an ellipsis');
  assert.ok(classes(link).includes('block'), 'the cut works because the link fills its cell');
  assert.equal(link.attributes.title, LONG, 'the full name is the link title');
  for (const short of ['Server', 'Web app']) {
    const n = ui.cells(ui.rowOf(short))[0]!;
    assert.ok(classes(n).some((c) => /^max-w-/.test(c)), `${short} is in a capped cell too`);
  }
});

test('structure widths: the status and "Last checked" cells, and every other short value, do not wrap', async (t) => {
  const ui = await table(t);
  for (const heading of ['Status', 'Last checked', 'Features']) {
    const c = ui.cell(LONG, heading);
    assert.ok(classes(c).includes('whitespace-nowrap'), `${heading} stays on one line`);
  }
  assert.match(ui.cell(LONG, 'Last checked').textContent, /never checked/i);
  // Only the name may be cut; no other column has a cap or an ellipsis.
  for (const c of ui.cells(ui.rowOf(LONG)).slice(1)) assert.ok(classes(c).includes('whitespace-nowrap') && !classes(c).some((x) => /^max-w-|^truncate$/.test(x)), c.textContent);
});

test('structure widths: the phone list keeps showing the whole name', () => {
  const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
  assert.match(text, /<NameCell row=\{r\} base=\{base\} \/>/, 'the phone list does not pass capped');
});
