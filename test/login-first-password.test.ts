// With no password yet, the login screen asks for one to be chosen before it offers a box to type it in.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { draw, FakeNode } from './fake-page.ts';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const { Login } = await import(appFile);

const CHOSEN = 'I have chosen a password';
const STILL_NONE = 'Still no password. Run the line that matches how Kaiju was installed, then press the button again.';
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

async function open(t: TestContext) {
  const planner = { passwordSet: false, down: false };
  const focused: string[] = [];
  t.mock.method(FakeNode.prototype, 'focus', function (this: FakeNode) { focused.push(this.nodeName); });
  const page = await draw(t, createElement(Login, { onDone: () => {} }), () => {
    if (planner.down) throw new Error('offline');
    return { loggedIn: false, passwordSet: planner.passwordSet };
  });
  const named = (name: string) => page.all().filter((n) => n.nodeName === name);
  const button = (label: string) => named('BUTTON').find((b) => b.textContent === label);
  const status = () => page.all().filter((n) => n.attributes.role === 'status').map((n) => n.textContent);
  const press = async () => {
    await act(async () => props(button(CHOSEN)).onClick());
    await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  };
  /** Whether the screen offers the password box and the Log in button. */
  const form = () => ({ box: named('INPUT').length === 1, logIn: !!button('Log in') });
  return { planner, focused, page, button, status, press, form };
}

test('first password: with none chosen there is no box to type in, only the button to say it is done', async (t) => {
  const p = await open(t);
  assert.deepEqual(p.form(), { box: false, logIn: false });
  const chosen = p.button(CHOSEN)!;
  assert.equal(chosen.attributes.type, 'button', 'pressing it does not send the form');
  assert.match(chosen.attributes.class, /(^| )min-h-11( |$)/, 'at least 44px tall');
  assert.match(chosen.attributes.class, /(^| )w-full( |$)/);
  assert.deepEqual(p.status(), ['']);
  assert.match(p.page.textContent, /Then log in with the new password\./);
});

test('first password: pressing the button while there is still none says what to do', async (t) => {
  const p = await open(t);
  await p.press();
  assert.deepEqual(p.status(), [STILL_NONE]);
  assert.deepEqual(p.form(), { box: false, logIn: false });
});

test('first password: once one is chosen the button brings the password box, ready to type in, and Log in', async (t) => {
  const p = await open(t);
  p.planner.passwordSet = true;
  p.focused.length = 0;
  await p.press();
  assert.deepEqual(p.form(), { box: true, logIn: true });
  assert.deepEqual(p.focused, ['INPUT']);
  assert.equal(p.button(CHOSEN), undefined);
});

test('first password: if the check fails the usual form comes back, and the check can be repeated', async (t) => {
  const p = await open(t);
  p.planner.down = true;
  await p.press();
  assert.deepEqual(p.form(), { box: true, logIn: true });
  assert.match(p.status()[0], /^Could not check for your password\./);
  p.planner.down = false;
  p.planner.passwordSet = true;
  await p.press();
  assert.deepEqual(p.form(), { box: true, logIn: true });
  assert.equal(p.button(CHOSEN), undefined);
});
