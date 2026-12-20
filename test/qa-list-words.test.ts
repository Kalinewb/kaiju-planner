// Each card in the Test checklists list says its results in words, not bare symbols, and its progress bar says the same
// words to a screen reader. The wording is listWords in shared/qa.ts; the screen is drawn by React into just enough of a
// page and talks to a real server held in memory (the harness of cleared-name-every-way.test.ts).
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
import { listWords, tally, NO_CHECKS_WORDS } from '../shared/qa.ts';
import type { QaItem, QaState } from '../shared/qa.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

const items = (...states: QaState[]): QaItem[] => states.map((state, i) => ({ id: `i${i}`, text: `Check ${i + 1}`, state, note: '' }));

// ── The words ────────────────────────────────────────────────────────────────────────────────────────────────

test('listWords says every result in words, skipped and not tested included, of the total', () => {
  assert.equal(listWords(tally(items('pass', 'pass', 'fail', 'skip', 'todo', 'todo', 'todo'))), '2 passed, 1 failed, 1 skipped, 3 not tested, of 7 checks');
});

test('listWords leaves out the parts that are 0', () => {
  assert.equal(listWords(tally(items('todo', 'todo'))), '2 not tested, of 2 checks');
  assert.equal(listWords(tally(items('pass', 'skip', 'skip'))), '1 passed, 2 skipped, of 3 checks');
  assert.doesNotMatch(listWords(tally(items('fail', 'fail'))), /\b0\b|passed|skipped|not tested/);
});

test('listWords says "check" for one check', () => {
  assert.equal(listWords(tally(items('skip'))), '1 skipped, of 1 check');
  assert.equal(listWords(tally(items('todo'))), '1 not tested, of 1 check');
});

test('listWords counts skipped checks, so the numbers always add up to the total', () => {
  for (const list of [items('skip'), items('pass', 'skip', 'fail', 'todo'), items('skip', 'skip', 'todo'), items('pass', 'fail')]) {
    const words = listWords(tally(list));
    const sum = [...words.matchAll(/(\d+) (?:passed|failed|skipped|not tested)/g)].reduce((a, m) => a + Number(m[1]), 0);
    assert.equal(sum, list.length, words);
    assert.match(words, new RegExp(`of ${list.length} checks?$`));
  }
  // A result the list does not know is counted as not tested, never dropped.
  assert.equal(listWords({ pass: 1, fail: 0, skip: 0, total: 3 }), '1 passed, 2 not tested, of 3 checks');
});

test('listWords says so for an empty checklist', () => {
  assert.equal(listWords(tally([])), NO_CHECKS_WORDS);
  assert.equal(NO_CHECKS_WORDS, 'No checks added yet');
});

// ── On screen ────────────────────────────────────────────────────────────────────────────────────────────────

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.querySelectorAll = () => [];
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { QaPage } = await load('../web/src/qa.tsx');
const { dismiss } = await load('../web/src/toast.tsx');
const { qaSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');
const { createRoot } = await import('react-dom/client');

async function page(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const mixed = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Login checks', notes: '', items: JSON.stringify(items('pass', 'pass', 'fail', 'skip', 'todo', 'todo', 'todo')) } });
  const empty = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Signup checks', notes: '', items: '[]' } });

  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => {
    await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); await qaSaves.finish(mixed.id); await qaSaves.finish(empty.id); });
    await act(async () => root.unmount());
  });
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project } }), children: [{ path: '/qa', element: createElement(QaPage) }] }], { initialEntries: ['/qa'] });
  await act(async () => root.render(createElement(RouterProvider, { router }, null)));
  await screenSettler(box)();
  /** The list card of the checklist with this name: the button that starts with it. */
  const card = (name: string): any => {
    const n = box.all().find((x: any) => x.nodeName === 'BUTTON' && String(x.textContent).startsWith(name));
    assert.ok(n, `no card for "${name}"`);
    return n;
  };
  const bar = (c: any): any => { const n = c.all().find((x: any) => x.attributes?.role === 'progressbar'); assert.ok(n, 'the card has a progress bar'); return n; };
  return { card, bar };
}

test('a checklist card says skipped and not tested in words, and its progress bar says the same', async (t) => {
  const { card, bar } = await page(t);
  const words = '2 passed, 1 failed, 1 skipped, 3 not tested, of 7 checks';
  const login = card('Login checks');
  assert.ok(String(login.textContent).includes(words), login.textContent);
  assert.match(login.textContent, /skipped/);
  assert.match(login.textContent, /not tested/);
  assert.doesNotMatch(login.textContent, /[✓✕○]/, 'no bare symbols stand in for words');
  assert.equal(bar(login).attributes['aria-valuetext'], words);
  assert.equal(String(bar(login).attributes['aria-valuenow']), '57'); // 4 of 7 have a result
});

test('an empty checklist card says it has no checks, in words and to a screen reader', async (t) => {
  const { card, bar } = await page(t);
  const signup = card('Signup checks');
  assert.ok(String(signup.textContent).includes(NO_CHECKS_WORDS), signup.textContent);
  assert.equal(bar(signup).attributes['aria-valuetext'], NO_CHECKS_WORDS);
});
