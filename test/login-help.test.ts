// The login screen says what to do when the password is forgotten, or when none has been set.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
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

const COMMANDS = ['kaiju-set-password', 'npm run set-password', 'docker compose exec kaiju node server/cli.ts set-password'];

async function open(t: TestContext, passwordSet: boolean) {
  const page = await draw(t, createElement(Login, { onDone: () => {} }), () => ({ authenticated: false, passwordSet }));
  const named = (name: string) => page.all().filter((n) => n.nodeName === name);
  return { page, named };
}

test('login help: Forgot your password? opens under Log in and gives the steps', async (t) => {
  const { page, named } = await open(t, true);
  const [details, ...more] = named('DETAILS');
  assert.ok(details && more.length === 0, 'one disclosure');
  assert.equal('open' in details.attributes, false, 'closed until asked for');
  const summary = details.childNodes[0];
  assert.equal(summary.nodeName, 'SUMMARY', 'a summary is reachable by keyboard and touch');
  assert.equal(summary.textContent, 'Forgot your password?');
  assert.match(summary.attributes.class, /(^| )min-h-11( |$)/, 'at least 44px tall');
  const all = page.all();
  assert.ok(all.indexOf(details) > all.indexOf(named('BUTTON')[0]), 'under the Log in button');
  assert.deepEqual(named('CODE').map((n) => n.textContent), COMMANDS);
  assert.ok(named('CODE').every((n) => details.all().includes(n)), 'the commands are inside the disclosure');
  assert.match(details.textContent, /computer or container that runs Kaiju, open its console and run: kaiju-set-password/);
  assert.match(details.textContent, /installed Kaiju yourself, run this in the Kaiju folder: npm run set-password/);
  assert.match(details.textContent, /Then log in with the new password\./);
});

test('login help: with no password set, the same steps show without opening anything', async (t) => {
  const { page, named } = await open(t, false);
  assert.equal(named('DETAILS').length, 0, 'nothing was forgotten yet, so the steps show only once');
  assert.match(page.textContent, /No password has been set yet\./);
  assert.deepEqual(named('CODE').map((n) => n.textContent), COMMANDS);
  assert.match(page.textContent, /Then log in with the new password\./);
});
