// Next to Copy command, the new token's box says the command holds a secret key and what to do if it was shared.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import ts from 'typescript';
import { connectCommand, guessShell } from '../shared/connect.ts';
import { draw } from './fake-page.ts';
import { assertBefore } from './text-order.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

const NOTE = 'This command contains a secret key, so do not share it. If you did, press Revoke next to this token below, then create a new one.';

async function box(t: TestContext, token: string) {
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const drawn = await draw(t, createElement(ConnectClaude, { tokenId: 't1', token, name: 'Laptop', scope: 'drafts', onConnected() {}, onSaved() {}, onDone() {} }), () => []);
  return drawn.textContent as string;
}

test('the secret key warning sits between Copy command and the command', async (t) => {
  const text = await box(t, 'kp_secret');
  assertBefore(text, 'Copy command', NOTE);
  assertBefore(text, NOTE, connectCommand(guessShell(navigator.userAgent), location.origin, 'kp_secret'));
});

test('the warning leaves with the command once it is saved', async (t) => {
  assert.doesNotMatch(await box(t, ''), /secret key/);
});

test('the Revoke button the warning names is the one in the token list below the box', () => {
  const settings = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assertBefore(settings, '<ConnectClaude ', '>Revoke</Button>');
});
