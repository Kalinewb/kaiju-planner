// In the "Copy this now" box, "I have saved it" is a bordered button like "Copy command" beside it,
// not the plain grey ghost style that looked switched off on the amber-tinted box. It stays 44 px tall.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

async function buttons(t: TestContext, onSaved = () => {}) {
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const box = await draw(t, createElement(ConnectClaude, { tokenId: 't1', token: 'kp_secret', name: 'Laptop', scope: 'drafts', onConnected() {}, onSaved, onDone() {} }), () => []);
  const named = (label: string) => {
    const b: any = box.all().find((n) => n.nodeName === 'BUTTON' && (label === 'Copy command' ? n.textContent.startsWith(label) : n.textContent === label));
    assert.ok(b, `a "${label}" button is on screen`);
    return { node: b, props: b[Object.keys(b).find((k) => k.startsWith('__reactProps'))!], classes: (b[Object.keys(b).find((k) => k.startsWith('__reactProps'))!].className as string).split(' ') };
  };
  return { named, text: () => box.textContent };
}

test('"I have saved it" has a border and a panel fill, like "Copy command"', async (t) => {
  const { named } = await buttons(t);
  const saved = named('I have saved it'), copy = named('Copy command');
  for (const c of ['border', 'border-line', 'bg-panel']) {
    assert.ok(copy.classes.includes(c), `Copy command has ${c}`);
    assert.ok(saved.classes.includes(c), `I have saved it has ${c}`);
  }
});

test('"I have saved it" is not the grey ghost style and keeps its 44 px height', async (t) => {
  const { named } = await buttons(t);
  const { classes } = named('I have saved it');
  assert.ok(!classes.includes('text-muted'), 'the text is not the dimmed ghost colour');
  assert.ok(classes.includes('min-h-11'), '44 px tall');
});

test('pressing "I have saved it" still tells the page the command is saved, once', async (t) => {
  let pressed = 0;
  const { named } = await buttons(t, () => { pressed++; });
  const { act } = await import('react');
  await act(async () => { named('I have saved it').props.onClick(); });
  assert.equal(pressed, 1);
});

test('with the command hidden, the box shows the connection check and no token', async (t) => {
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const box = await draw(t, createElement(ConnectClaude, { tokenId: 't1', token: '', name: 'Laptop', scope: 'drafts', onConnected() {}, onDone() {} }), () => []);
  assert.match(box.textContent, /is now hidden/);
  assert.match(box.textContent, /Waiting for Claude Code to connect/);
});

test('the button is drawn in the source without the ghost variant', () => {
  const source = readFileSync(new URL('../web/src/connect-claude.tsx', import.meta.url), 'utf8');
  const line = source.split('\n').find((l) => l.includes("'I have saved it'"))!;
  assert.ok(line && !/variant="ghost"/.test(line));
});
