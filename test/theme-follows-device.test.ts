// Until someone presses Light or Dark, Kaiju follows the device, also when the device switches while it is
// open: the button's word and the browser's top bar change with the page. A stored choice stays put.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { BAR_COLOURS, followDeviceBar } from '../web/src/bar-colour.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

/** The device's light or dark setting, which a test can switch. */
function device(startsDark = false) {
  const listeners = new Set<() => void>();
  const query = {
    matches: startsDark,
    addEventListener: (_: string, f: () => void) => { listeners.add(f); },
    removeEventListener: (_: string, f: () => void) => { listeners.delete(f); },
  };
  return { query, switchTo(dark: boolean) { query.matches = dark; listeners.forEach((f) => f()); } };
}

const root: { dataset: { theme?: string } } = { dataset: {} };
Object.defineProperties(FakeNode.prototype, { documentElement: { configurable: true, get: () => root } });
let current = device();
const stored: [string, string][] = [];
Object.assign(globalThis, {
  document: new FakeNode(9, '#document', null),
  matchMedia: () => current.query,
  localStorage: { setItem: (k: string, v: string) => { stored.push([k, v]); } },
});
const app: string = '../web/src/App.tsx';
const { useTheme } = await import(app);

/** Draws the button's label and hands back the word on it and a way to press it. */
async function button(t: TestContext) {
  let flip = () => {};
  const Button = () => { const theme = useTheme(); flip = theme.flip; return createElement(Fragment, null, theme.label); };
  const box = await draw(t, createElement(Button), () => ({}));
  Object.assign(globalThis.document, { querySelectorAll: () => [] });
  return { word: () => box.textContent.replace(/[☀☾]/, '').trim(), press: () => act(async () => flip()) };
}

test('theme: with no choice stored, the button word follows the device while Kaiju is open', async (t) => {
  root.dataset = {}; current = device(); stored.length = 0;
  const b = await button(t);
  assert.equal(b.word(), 'Dark');
  await act(async () => current.switchTo(true));
  assert.equal(b.word(), 'Light');
  await act(async () => current.switchTo(false));
  assert.equal(b.word(), 'Dark');
  assert.deepEqual(stored, [], 'following the device stores nothing');
});

test('theme: a press stores the choice, and the device no longer changes the word', async (t) => {
  root.dataset = {}; current = device(true); stored.length = 0;
  const b = await button(t);
  await b.press();
  assert.equal(b.word(), 'Dark');
  assert.equal(root.dataset.theme, 'light');
  assert.deepEqual(stored, [['kaiju-theme', 'light']]);
  await act(async () => current.switchTo(false));
  await act(async () => current.switchTo(true));
  assert.equal(b.word(), 'Dark');
});

test('theme: a choice stored earlier wins over the device', async (t) => {
  root.dataset = { theme: 'dark' }; current = device();
  const b = await button(t);
  assert.equal(b.word(), 'Light');
  await act(async () => current.switchTo(true));
  await act(async () => current.switchTo(false));
  assert.equal(b.word(), 'Light');
});

/** The browser bar's two tags, one for light and one for dark devices. */
function bar(theme?: string) {
  const tags = [BAR_COLOURS.light, BAR_COLOURS.dark].map((content: string) => {
    const tag = { content, setAttribute: (_: string, value: string) => { tag.content = value; } };
    return tag;
  });
  const dark = device();
  const dataset = { theme };
  followDeviceBar({ documentElement: { dataset }, querySelectorAll: () => tags }, dark.query);
  return { dark, dataset, colours: () => tags.map((tag) => tag.content) };
}

test('theme: with no choice, the top bar is repainted each time the device switches', () => {
  const b = bar();
  b.dark.switchTo(true);
  assert.deepEqual(b.colours(), [BAR_COLOURS.dark, BAR_COLOURS.dark]);
  b.dark.switchTo(false);
  assert.deepEqual(b.colours(), [BAR_COLOURS.light, BAR_COLOURS.light]);
});

test('theme: a choice keeps the top bar as it is when the device switches, also one made after start', () => {
  const b = bar();
  b.dataset.theme = 'light';
  b.dark.switchTo(true);
  assert.deepEqual(b.colours(), [BAR_COLOURS.light, BAR_COLOURS.dark]);
});

test('theme: the app follows the device from the start, on every screen', () => {
  assert.match(readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8'), /followDeviceBar\(document, matchMedia\('\(prefers-color-scheme: dark\)'\)\)/);
});
