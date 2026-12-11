// While the password is checked, the Log in button says "Logging in…" and cannot be pressed again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { draw } from './fake-page.ts';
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

test('login: the button reads "Logging in…" while the password is checked, then "Log in" again after a refusal', async (t) => {
  const page = await draw(t, createElement(Login, { onDone: () => assert.fail('logged in') }), () => ({ authenticated: false, passwordSet: true }));
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (name: string) => page.all().find((n) => n.nodeName === name)!;
  let refuse = () => {};
  globalThis.fetch = (() => new Promise<Response>((done) => {
    refuse = () => done(new Response(JSON.stringify({ error: 'Wrong password. Try again.' }), { status: 401 }));
  })) as typeof fetch;

  await act(async () => props(find('INPUT')).onChange({ target: { value: 'guess' } }));
  const button = find('BUTTON');
  assert.equal(button.textContent, 'Log in');
  await act(async () => { void props(find('FORM')).onSubmit({ preventDefault() {} }); });
  assert.equal(button.textContent, 'Logging in…');
  assert.equal(props(button).disabled, true);

  await act(async () => { refuse(); await new Promise<void>((done) => setTimeout(done, 0)); });
  assert.equal(button.textContent, 'Log in');
  assert.equal(props(button).disabled, false);
  const alert = page.all().find((n) => n.attributes.role === 'alert');
  assert.equal(alert?.textContent, 'Wrong password. Try again.');
});
