// New project: every answer typed into the guided questions reaches the stored project, under its own field. The page
// talks to a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ComponentType } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/pages-projects.tsx';

/** The fields the questions fill, in the order they are asked, with an answer of its own for each. */
const ANSWERS: [string, string][] = [
  ['name', 'Garden app'],
  ['description', 'Plan what to sow'],
  ['problem', 'I forget the dates'],
  ['users', 'Me and my neighbour'],
  ['objectives', 'Sow on time\nWaste less seed'],
  ['core_functionality', 'A sowing calendar'],
  ['constraints', 'Weekends only'],
];

/** A real, logged-in server with no projects, and the New project page. */
async function show(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const net = { cookie: login.headers.get('set-cookie')!.split(';')[0], sent: [] as string[] };

  // The page itself must be there before React is loaded, so the module is imported inside the drawn route.
  let Screen: ComponentType | undefined;
  const Late = () => (Screen ? createElement(Screen) : null);
  const router = createMemoryRouter([{ path: '/', element: createElement(Late) }, { path: '*', element: null }]);
  t.after(() => router.dispose());
  Screen = (await import(file)).NewProject;
  const box = await draw(t, createElement(RouterProvider, { router }), () => null);
  // `draw` puts the real fetch back when the test ends.
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    net.sent.push(`${init.method ?? 'GET'} ${url}`);
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie: net.cookie } });
  }) as typeof fetch;

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: FakeNode) => boolean) => { const n = box.all().find(what); assert.ok(n, `not on screen: ${box.textContent}`); return n; };
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 100)); });
  const button = (label: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  // The move-on button is the main one; its words differ from question to question, so it is not found by them.
  const mainButton = () => find((n) => n.nodeName === 'BUTTON' && props(n).className?.includes('bg-accent'));
  const click = async (n: FakeNode) => {
    assert.ok(!props(n).disabled, `"${n.textContent}" cannot be pressed`);
    await act(async () => props(n).onClick());
    await settle();
  };
  const input = () => find((n) => n.attributes.id === 'q');
  const type = (value: string) => act(async () => props(input()).onChange({ target: { value } }));
  const next = () => click(mainButton());
  return {
    store, net, router, box, type, next,
    press: (label: string) => click(button(label)),
    /** What Enter in a one-line box does. */
    enter: async () => { await act(async () => props(find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} })); await settle(); },
    answer: () => props(input()).value as string,
    question: () => find((n) => n.nodeName === 'LABEL').textContent,
    /** The button with these words, if it is there and can be pressed. */
    usable: (label: string) => box.all().some((n) => n.nodeName === 'BUTTON' && n.textContent === label && !props(n).disabled),
    mainButton: () => props(mainButton()),
    alert: () => box.all().find((n) => n.attributes.role === 'alert')?.textContent,
    projects: () => store.list({ kind: 'project' }),
    /** Types the first `count` answers, moving on after each but the last of them. */
    fill: async (count: number) => {
      for (const [i, [, value]] of ANSWERS.slice(0, count).entries()) {
        if (i > 0) await next();
        await type(value);
      }
    },
  };
}

test('every answer is stored under its own field, and the page goes to the project definition', async (t) => {
  const ui = await show(t);
  await ui.fill(ANSWERS.length);

  await ui.press('Back');
  assert.equal(ui.answer(), ANSWERS.at(-2)![1], 'the answer is still there after going back');
  await ui.next();
  assert.equal(ui.answer(), ANSWERS.at(-1)![1]);

  await ui.press('Finish and review');
  const [project, ...others] = ui.projects();
  assert.equal(others.length, 0);
  assert.deepEqual(project.data, Object.fromEntries(ANSWERS));
  assert.equal(ui.router.state.location.pathname, `/p/${project.id}/definition`);
});

test('without a name there is no moving on and no saving for later', async (t) => {
  const ui = await show(t);
  const first = ui.question();
  for (const name of ['', '   ']) {
    await ui.type(name);
    assert.equal(ui.mainButton()['aria-disabled'] || ui.mainButton().disabled, true);
    assert.equal(ui.usable('Save and finish later'), false);
    if (!ui.mainButton().disabled) await ui.next();
    await ui.enter();
    assert.equal(ui.question(), first);
  }
  assert.deepEqual(ui.net.sent, []);
  assert.equal(ui.projects().length, 0);
});

test('Save and finish later halfway keeps the answers typed so far', async (t) => {
  const ui = await show(t);
  await ui.fill(4);
  await ui.press('Save and finish later');
  const [project] = ui.projects();
  assert.deepEqual(project.data, Object.fromEntries(ANSWERS.slice(0, 4)));
  assert.equal(ui.router.state.location.pathname, `/p/${project.id}/definition`);
});

test('a refused save shows the planner\'s message, keeps the answers and stays on the page', async (t) => {
  const ui = await show(t);
  await ui.fill(3);
  const { cookie } = ui.net;
  // The login ran out while the questions were being answered.
  ui.net.cookie = '';
  const refusal = await (await fetch('/api/entities', { method: 'POST', body: '{}' })).json() as { error: string };
  const question = ui.question();

  await ui.press('Save and finish later');
  assert.ok(refusal.error);
  assert.equal(ui.alert(), refusal.error);
  assert.equal(ui.router.state.location.pathname, '/');
  assert.equal(ui.question(), question);
  assert.equal(ui.answer(), ANSWERS[2][1]);
  assert.equal(ui.projects().length, 0);

  // Once logged in again, the same answers are saved.
  ui.net.cookie = cookie;
  await ui.press('Save and finish later');
  assert.deepEqual(ui.projects()[0].data, Object.fromEntries(ANSWERS.slice(0, 3)));
});
