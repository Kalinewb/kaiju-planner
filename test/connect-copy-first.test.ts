// In the "Copy this now" box, Copy command comes before the command, and the command sits in a short box
// that scrolls and takes the keyboard, so a long command does not push everything off a phone screen.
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

async function newTokenBox(t: TestContext) {
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const box = await draw(t, createElement(ConnectClaude, { tokenId: 't1', token: 'kp_secret', name: 'Laptop', scope: 'drafts', onConnected() {}, onDone() {} }), () => []);
  const pre: any = box.all().find((n) => n.nodeName === 'PRE');
  const props = pre[Object.keys(pre).find((k) => k.startsWith('__reactProps'))!];
  return { text: box.textContent, pre, props, command: connectCommand(guessShell(navigator.userAgent), location.origin, 'kp_secret') };
}

test('Copy command comes before the command, and the closing button after it', async (t) => {
  const { text, pre, command } = await newTokenBox(t);
  assert.equal(pre.textContent, command, 'the box holds the whole command, unchanged');
  assertBefore(text, 'Copy command', command);
  assertBefore(text, command, 'I have saved it');
});

test('the command box has a height limit, scrolls and can be reached by keyboard', async (t) => {
  const { props } = await newTokenBox(t);
  const classes = props.className.split(' ');
  assert.ok(classes.includes('max-h-32'), 'limited height');
  assert.ok(classes.includes('overflow-y-auto'), 'the rest is reached by scrolling');
  assert.equal(props.tabIndex, 0);
  assert.ok(props['aria-label'], 'a screen reader says what the box is');
  assert.match(readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8'), /pre:focus-visible[^{]*\{ outline/, 'the keyboard is visible on it');
});
