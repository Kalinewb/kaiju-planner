// "Copy for Claude Code" on the Issues page copies exactly the issues listed on screen:
// the chosen severity and search text go with the request, so nothing filtered out is handed over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const copied: string[] = [];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'test', clipboard: { writeText: async (text: string) => { copied.push(text); } } } });

const issuesFile: string = '../web/src/issues.tsx';
const { IssuesPage } = await import(issuesFile);
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

const ISSUES = [
  { name: 'Door sticks', severity: 'High', problem: 'The door does not open.' },
  { name: 'Door paint peels', severity: 'Low', problem: 'Flakes on the floor.' },
  { name: 'Roof leaks', severity: 'High', problem: 'Water comes in.' },
  { name: 'Window fogs', severity: 'Not set', problem: 'Cannot see out.' },
  // The words "gate latch" are found only across the end of the name and the start of the problem.
  { name: 'Broken gate', severity: 'Medium', problem: 'latch is loose.' },
];

/** Draws the Issues page against the real app. */
async function open(t: TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = (m: string, p: string, b?: unknown, cookie = '') => app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).headers.get('set-cookie')!.split(';')[0];
  const create = async (b: unknown) => (await call('POST', '/api/entities', b, cookie)).json() as Promise<any>;
  const project = await create({ kind: 'project', data: { name: 'Garden' } });
  for (const data of ISSUES) await create({ kind: 'issue', project_id: project.id, data });

  const asked: URLSearchParams[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    assert.ok(!init.method || init.method === 'GET', `unexpected change ${url}`);
    if (url.includes('/issues-brief')) asked.push(new URL(url, 'http://planner').searchParams);
    return call('GET', url, undefined, cookie);
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box: any = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/issues'] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
      createElement(Route, { path: '/issues', element: createElement(IssuesPage) }))))));

  const all = (): any[] => box.all();
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await act(async () => { await new Promise((done) => setImmediate(done)); });
    assert.ok(ready(), 'the page got there');
  };
  await until(() => all().some((n) => n.nodeName === 'LI'));
  const choose = (label: string, value: string) => act(async () => props(all().find((n) => n.attributes['aria-label'] === label)).onChange({ target: { value } }));
  /** The names listed on screen. */
  const listed = () => all().filter((n) => n.nodeName === 'LI').map((li) => ISSUES.find((i) => li.textContent.includes(i.name))!.name).sort();
  /** Presses the copy button; gives what was asked for and the names in the copied text. */
  const copy = async () => {
    const before = copied.length;
    const button = all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Copy for Claude Code'));
    await act(async () => props(button).onClick({ currentTarget: button }));
    await until(() => copied.length > before);
    const text = copied.at(-1)!;
    return { query: asked.at(-1)!, text, names: [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]).sort() };
  };
  return { choose, listed, copy };
}

test('with no filters the copy asks for no severity or search, and holds the whole list', async (t) => {
  const { listed, copy } = await open(t);
  const got = await copy();
  assert.equal(got.query.has('severity'), false);
  assert.equal(got.query.has('q'), false);
  assert.equal(listed().length, ISSUES.length);
  assert.deepEqual(got.names, listed());
});

test('a severity and a search text narrow the copy to the issues listed', async (t) => {
  const { choose, listed, copy } = await open(t);
  await choose('Severity', 'High');
  await choose('Search issues', 'DOOR');
  const got = await copy();
  assert.deepEqual(listed(), ['Door sticks']);
  assert.deepEqual(got.names, listed());
});

test('the severity "Not set" is copied on its own', async (t) => {
  const { choose, listed, copy } = await open(t);
  await choose('Severity', 'Not set');
  const got = await copy();
  assert.deepEqual(listed(), ['Window fogs']);
  assert.deepEqual(got.names, listed());
});

test('the screen and the copy search the same text, with a space between name and problem', async (t) => {
  const { choose, listed, copy } = await open(t);
  for (const [search, want] of [['gate latch', ['Broken gate']], ['gatelatch', []]] as const) {
    await choose('Search issues', search);
    assert.deepEqual(listed(), want, search);
    assert.deepEqual((await copy()).names, want, search);
  }
});

test('a filter that matches nothing copies no issue', async (t) => {
  const { choose, listed, copy } = await open(t);
  await choose('Severity', 'Blocker');
  const got = await copy();
  assert.deepEqual(listed(), []);
  assert.deepEqual(got.names, []);
  assert.match(got.text, /No matching issues/);
});
