// An address no page answers says so, with a way on; the redirects for old addresses still land where they did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode, draw } from './fake-page.ts';
import { headerTitle } from '../web/src/phone-header.ts';
import { pageTitle, routeParts } from '../web/src/page-title.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// What the whole app asks of the page, beyond what draw() gives.
let win: object | undefined;
Object.defineProperty(globalThis, 'window', { configurable: true, get: () => win, set: (w) => { win = w && Object.assign(w, { scrollTo() {} }); } });
Object.defineProperties(FakeNode.prototype, {
  documentElement: { configurable: true, get: () => ({ classList: { add() {}, remove() {} }, dataset: {} }) },
  activeElement: { configurable: true, get: () => null },
});
Object.assign(FakeNode.prototype, { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, scrollIntoView() {} });
Object.assign(globalThis, {
  document: new FakeNode(9, '#document', null),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
});
const appFile: string = '../web/src/App.tsx';
const { App } = await import(appFile);

const PASSWORD = 'correct horse battery';

/** A real planner holding one project with one component, and the whole app drawn against it. */
async function planner(fourPlaces: boolean) {
  const db = openDb(':memory:');
  const auth = new Auth(db);
  auth.setPassword(PASSWORD);
  const store = new Store(db);
  const project = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed' } });
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const set = await app.request('/api/experimental', { method: 'POST', headers: { ...headers, cookie }, body: JSON.stringify({ four_places: fourPlaces }) });
  assert.equal(set.status, 200);
  const send = (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...headers, cookie } });
  return { project, part, send };
}

async function open(t: TestContext, p: Awaited<ReturnType<typeof planner>>, address: string) {
  // The same kind of router the app runs in (router.tsx): the screens that guard unsaved text need it.
  const router = createMemoryRouter([{ path: '*', element: createElement(App) }], { initialEntries: [address] });
  // draw() answers by itself; the app is only given the real planner once it is there to ask.
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await draw(t, createElement('div'), () => null);
  globalThis.fetch = ((url: string, init?: RequestInit) => p.send(url, init)) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const page = (globalThis.document as any).createElement('div') as FakeNode;
  const root = createRoot(page as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const main = () => page.all().find((n) => n.nodeName === 'MAIN');
  // Pages are fetched when they open, so wait until nothing says it is still loading.
  let quiet = 0;
  for (let i = 0; i < 400 && quiet < 5; i++) {
    await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
    quiet = main() && !page.textContent.includes('Loading…') ? quiet + 1 : 0;
  }
  assert.equal(quiet, 5, `${address} never finished loading`);
  const inMain = (name: string) => main()!.all().filter((n) => n.nodeName === name);
  return { at: () => router.state.location.pathname + router.state.location.search, text: () => main()!.textContent, inMain };
}

const HEADING = 'This page does not exist';

for (const fourPlaces of [false, true]) {
  const layout = fourPlaces ? 'Four places on' : 'Four places off';

  test(`not found (${layout}): an unknown address says so, stays put, and offers a way on`, async (t) => {
    const p = await planner(fourPlaces);
    const P = `/p/${p.project.id}`;
    const N = `${P}/n/${p.part.id}`;
    const overview = { href: '/', text: 'Go to Overview' };
    const dashboard = { href: `${P}/dashboard`, text: "Open the project's dashboard" };
    for (const [address, way] of [
      ['/nowhere', overview], ['/projects/nowhere', overview], ['/settings/nowhere', overview], ['/p', overview], ['/constructor', overview],
      [`${P}/nowhere`, dashboard], [`${P}/design`, dashboard], [`${P}/features/abc/nowhere`, dashboard], [`${P}/n`, dashboard], [`${P}/constructor`, dashboard],
      [`${N}/nowhere`, dashboard], [`${N}/history`, dashboard], [`${N}/features/abc/nowhere`, dashboard],
    ] as const) {
      const page = await open(t, p, address);
      assert.equal(page.at(), address, `${address} was sent elsewhere`);
      assert.ok(page.text().includes(HEADING), `${address}: ${page.text()}`);
      assert.ok(page.text().includes('The link may be old or mistyped.'), address);
      const link = page.inMain('A').find((n) => n.textContent === way.text);
      assert.ok(link, `${address}: no "${way.text}" link`);
      assert.equal(link.attributes.href, way.href, address);
      assert.match(link.attributes.class, /(^| )min-h-11( |$)/, `${address}: the link is not finger sized`);
    }
  });

  test(`not found (${layout}): old addresses still land where they did`, async (t) => {
    const p = await planner(fourPlaces);
    const P = `/p/${p.project.id}`;
    const N = `${P}/n/${p.part.id}`;
    for (const [from, to] of [
      [P, fourPlaces ? `${P}/progress` : P],
      [`${P}/parts`, `${P}/structure`],
      [`${P}/looks`, `${P}/looks`],
      [`${N}/looks`, `${N}/design?view=real`],
      [`${P}/features/new`, `${P}/features/new`], [`${P}/features/future`, `${P}/features/future`],
      [`${N}/features/new`, `${N}/features/new`], [`${N}/features/future`, `${N}/features/future`],
    ]) {
      const page = await open(t, p, from);
      assert.equal(page.at(), to, from);
      assert.ok(!page.text().includes(HEADING), `${from} says it does not exist`);
    }
  });
}

test('not found: a project that is gone still says that, not that the page does not exist', async (t) => {
  const p = await planner(false);
  const page = await open(t, p, '/p/gone/nowhere');
  assert.ok(page.text().includes('This project is not here any more.'), page.text());
  assert.ok(!page.text().includes(HEADING));
});

test('not found: an unknown address never borrows a name from the code or a feature', () => {
  assert.equal(pageTitle('/constructor'), 'Kaiju Planner');
  assert.equal(pageTitle('/p/x/toString'), 'Kaiju Planner');
  assert.equal(headerTitle('/constructor'), 'Kaiju Planner');
  assert.equal(routeParts('/p/x/features/abc/nowhere').fid, undefined);
  assert.equal(routeParts('/p/x/features/abc/').fid, 'abc');
});
