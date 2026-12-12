// When "✕ No" fails on Needs you, the message names the items left as they were and says what to do next.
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
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { noFailedMessage } from '../shared/needsPage.ts';
import { FakeNode } from './fake-page.ts';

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
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { NeedsYou } = await load('../web/src/needs.tsx');

/** A real planner with the draft component "Shed", which the feature "Lamp" belongs to. */
async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const request = async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const shed = store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed' } });
  store.create({ kind: 'feature', project_id: project.id, data: { name: 'Lamp', part_id: shed.id } });
  return { store, project, shed, request };
}

/** Draws "Needs you" for that planner. */
async function screen(t: TestContext) {
  // Messages close themselves after some seconds; the test must not wait for that.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => p.request(url, init)) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  // Lets requests be answered, and runs the short wait api.ts has before every list reloads.
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise<void>((done) => setImmediate(done)); t.mock.timers.tick(100); });
  };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project: p.project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: string, match: (n: any) => boolean) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && match(n));
    assert.ok(found, `no ${what} on screen: ${box.textContent}`);
    return found;
  };
  const press = async (name: string) => {
    const button = find(`button "${name}"`, (n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
    assert.ok(!('disabled' in button.attributes), `the button "${name}" is greyed out`);
    await act(async () => { props(button).onClick(); });
    await settle();
  };
  return { ...p, press, text: (): string => box.textContent };
}

const AGAIN = 'Check your connection, then press ✕ No again';

test('one failure names the item and gives a next step', () => {
  for (const status of [0, 500, 503]) assert.equal(noFailedMessage([{ title: 'Shed', status, reason: 'Something went wrong.' }]), `Did not say no to "Shed". ${AGAIN}`);
  assert.equal(noFailedMessage([]), '');
});

test('several failures name every item and give a next step', () => {
  const failed = ['Shed', 'Pond', 'Gate'].map((title) => ({ title, status: 0, reason: '' }));
  assert.equal(noFailedMessage(failed), `Did not say no to "Shed", "Pond" and "Gate". ${AGAIN}`);
});

test('a refusal gives its own reason, not connection advice', () => {
  const said = noFailedMessage([
    { title: 'Shed', status: 409, reason: 'Move it first, then try again.' },
    { title: 'Pond', status: 404, reason: 'That record was not found.' },
    { title: 'Gate', status: 409, reason: 'x', usedBy: ['A', 'B', 'C', 'D', 'E'] },
  ]);
  assert.equal(said, 'Did not say no to "Shed". Move it first, then try again. "Pond" is not here any more, so there was nothing to say no to. If you want it back, look in the Trash. Did not say no to "Gate", because it is still used by "A", "B", "C" and 2 more. Open those items and remove the link to "Gate", then press ✕ No again');
});

test('a refusal without words falls back to the connection step', () => {
  assert.equal(noFailedMessage([{ title: 'Shed', status: 400, reason: '' }]), `Did not say no to "Shed". ${AGAIN}`);
});

test('screen: No on a component that a feature is in says what still uses it', async (t) => {
  const s = await screen(t);
  await s.press('Say no to Shed');
  assert.ok(s.text().includes('Did not say no to "Shed", because it is still used by "Lamp". Open that item and remove the link to "Shed", then press ✕ No again'), s.text());
  assert.ok(!s.text().includes('Check your connection'), s.text());
  assert.equal(s.store.get(s.shed.id).title, 'Shed');
});
