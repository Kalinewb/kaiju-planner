// The offline screen and the lost-connection banner, drawn and used: "Try again" asks the planner again and says
// what happened, and the banner is only there while the connection is lost.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';
import { connection } from '../web/src/connection.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const { App, OfflineBanner } = await import(appFile);

// Unmounting (done by draw) stops the retry timer; this puts the shared connection state back.
afterEach(() => connection.report(true));

const STILL = 'Still no connection. Check the points above, then try again.';
const LOST = 'Connection to your planner lost. Changes may not be saved. Check your connection; this message goes away when it is back.';
const unreachable = (): never => { throw new TypeError('Failed to fetch'); };

const button = (page: FakeNode, name: string) => page.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
/** What React was told to do with a node: the fake page has no events of its own. */
const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const settle = () => new Promise<void>((done) => setTimeout(done, 0));

/** Opens the app with the planner out of reach; from then on each question waits until the test answers it. */
async function openOffline(t: Parameters<typeof draw>[0]) {
  const page = await draw(t, createElement(App), unreachable);
  const waiting: { url: string; resolve: (r: Response) => void; reject: (e: Error) => void }[] = [];
  globalThis.fetch = ((url: string) => new Promise<Response>((resolve, reject) => waiting.push({ url, resolve, reject }))) as typeof fetch;
  const press = () => act(async () => { props(button(page, 'Try again')!).onClick(); });
  return { page, waiting, press };
}

test('offline screen: Try again asks again, shows Trying… while waiting, then says there is still no connection', async (t) => {
  const { page, waiting, press } = await openOffline(t);
  assert.ok(page.textContent.includes("Can't reach your planner"));
  assert.equal(page.textContent.includes(STILL), false, 'nothing has been retried yet');

  for (const attempt of [1, 2]) {
    await press();
    assert.deepEqual(waiting.map((q) => q.url), Array(attempt).fill('/api/auth/status'), 'the planner is asked again');
    const trying = button(page, 'Trying…');
    assert.ok(trying && 'disabled' in trying.attributes, 'cannot be pressed twice');
    assert.equal(page.textContent.includes(STILL), false, 'no verdict while still waiting');

    await act(async () => { waiting.at(-1)!.reject(new TypeError('Failed to fetch')); await settle(); });
    assert.ok(page.textContent.includes(STILL));
    const again = button(page, 'Try again');
    assert.ok(again && !('disabled' in again.attributes), 'ready for another go');
  }
});

test('offline screen: when the planner answers that you are logged out, Try again shows the login screen', async (t) => {
  const { page, waiting, press } = await openOffline(t);
  await press();
  const loggedOut = () => new Response('{"loggedIn":false,"passwordSet":true}');
  globalThis.fetch = (async () => loggedOut()) as typeof fetch; // for what the login screen asks itself
  await act(async () => { waiting[0].resolve(loggedOut()); await settle(); });
  assert.ok(button(page, 'Log in'));
  assert.ok(page.all().some((n) => n.nodeName === 'INPUT' && n.attributes.id === 'pw'));
  assert.equal(page.textContent.includes("Can't reach your planner"), false);
});

test('connection banner: only there while the connection is lost', async (t) => {
  const page = await draw(t, createElement(OfflineBanner), () => ({ loggedIn: true }));
  assert.equal(page.textContent, '', 'nothing while connected');
  await act(async () => connection.report(false));
  assert.equal(page.textContent, LOST);
  await act(async () => connection.report(true));
  assert.equal(page.textContent, '', 'gone once the connection is back');
});
