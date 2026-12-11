// On Chat, the messages ("Sent", "Not sent") sit above the message box, so they never cover Send.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const { ChatPage } = await import('../web/src/chat.tsx');
const { ToastHost, dismiss, toast } = await import('../web/src/toast.tsx');

/** The messages are the `aria-live` element that is fixed to the screen; the conversation is `aria-live` too. */
const messages = (view: any) => view.all().find((n: any) => n.attributes['aria-live'] === 'polite' && /\bfixed\b/.test(n.attributes.class));

/** The Chat page and the messages, drawn for an empty chat. `leave` takes the page away and keeps the messages. */
async function chat(t: TestContext) {
  let leave = () => {};
  const context = { project: { id: 'p1' }, reload() {}, error: null, expState: { chat: true, four_places: false } };
  const router = () => {
    const routes = [{ element: createElement(Outlet, { context }), children: [
      { path: '/p/:pid/chat', element: createElement(ChatPage) },
      { path: '/elsewhere', element: createElement(Fragment) },
    ] }];
    const r = createMemoryRouter(routes, { initialEntries: ['/p/p1/chat'] });
    leave = () => { r.navigate('/elsewhere'); };
    return createElement(Fragment, null, createElement(RouterProvider, { router: r }), createElement(ToastHost));
  };
  const view = await draw(t, router(), () => ({ entries: [], has_more: false, waiting: 0, unread: 0, receipts: false }));
  t.after(() => { for (let last = toast('end'), id = 1; id <= last; id++) dismiss(id); });
  for (let i = 0; i < 300 && !view.all().some((n) => n.nodeName === 'FORM'); i++) await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  assert.ok(view.all().some((n) => n.nodeName === 'FORM'), `no message box: ${view.textContent}`);
  return { view, leave: () => act(async () => { leave(); }) };
}

test('chat messages: while Chat is shown they sit above the message box', async (t) => {
  const { view } = await chat(t);
  await act(async () => { toast('Sent'); });
  assert.ok(messages(view).style.bottom);
});

test('chat messages: after leaving Chat they are back in the corner', async (t) => {
  const { view, leave } = await chat(t);
  await leave();
  assert.ok(!view.all().some((n) => n.nodeName === 'FORM'));
  await act(async () => { toast('Saved'); });
  assert.ok(!messages(view).style.bottom);
  assert.match(messages(view).attributes.class, /\bbottom-3\b/);
});

test('chat messages: a short chat still has its message box at the bottom of the screen', async (t) => {
  const { view } = await chat(t);
  const form = view.all().find((n) => n.nodeName === 'FORM')!;
  const column = form.parentNode!;
  // The page fills the screen and the conversation takes the spare room, which pushes the box down.
  assert.match(column.attributes.class, /\bflex-col\b/);
  assert.match(column.attributes.class, /(^| )min-h-\[calc\(100dvh-/);
  assert.ok(column.all().some((n) => n.attributes['aria-live'] === 'polite' && /\bgrow\b/.test(n.attributes.class)));
});
