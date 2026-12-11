// The "Safety copies" card in Settings: hidden while the switch is off, and what it says when it is on.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import ts from 'typescript';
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
const file: string = '../web/src/daily-copies.tsx';
const { DailyCopiesCard } = await import(file);

const card = (t: TestContext, info: object, on = true) => draw(t, createElement(DailyCopiesCard, { settings: { data: { daily_copies: on }, error: null } }), () => info);
const NONE = { on: true, available: true, copies: [], last_error: null };
const copy = (made: Date, bytes: number) => ({ name: 'kaiju-2026-06-01.db', day: '2026-06-01', bytes, made: made.toISOString() });
const named = (box: FakeNode, name: string) => box.all().filter((n) => n.nodeName === name);

test('daily copies card: hidden while off or while the settings are not read, and asks the planner nothing', async (t) => {
  let asked = 0;
  for (const settings of [{ data: { daily_copies: false }, error: null }, { data: null, error: null }, { data: { daily_copies: true }, error: 'offline' }]) {
    const box = await draw(t, createElement(DailyCopiesCard, { settings }), () => { asked++; return NONE; });
    assert.equal(box.textContent, '');
  }
  assert.equal(asked, 0);
});

test('daily copies card: the last copy, how many are kept and their size together', async (t) => {
  const now = new Date();
  const box = await card(t, { ...NONE, copies: [copy(now, 8 * 1024 * 1024), copy(new Date(2020, 0, 2, 9, 0), 6 * 1024 * 1024)] });
  const time = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  assert.ok(box.textContent.includes(`Last copy: today ${time} · 2 kept · 14 MB`), box.textContent);
  assert.equal(named(box, 'H2')[0].textContent, 'Safety copies');
  assert.doesNotMatch(box.textContent, /first copy/);
});

test('daily copies card: the warning is shown beside the copies that were kept', async (t) => {
  const box = await card(t, { ...NONE, copies: [copy(new Date(2020, 0, 2, 9, 0), 100)], last_error: 'The disk may be full.' });
  assert.equal(box.all().find((n) => n.attributes.role === 'alert')?.textContent, 'The disk may be full.');
  assert.match(box.textContent, /Last copy: .*2020.* · 1 kept · 0\.1 MB/);
});

test('daily copies card: before the first copy, and on a planner that cannot keep them', async (t) => {
  assert.match((await card(t, NONE)).textContent, /The first copy is made within an hour\./);
  const box = await card(t, { ...NONE, available: false });
  assert.match(box.textContent, /This planner cannot keep safety copies here\./);
  assert.doesNotMatch(box.textContent, /first copy/);
});

test('daily copies card: only pages-misc.tsx imports it, so the first screen does not grow', () => {
  const src = new URL('../web/src/', import.meta.url);
  const importers = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && /['"]\.\/daily-copies\.tsx['"]/.test(readFileSync(new URL(f, src), 'utf8')));
  assert.deepEqual(importers, ['pages-misc.tsx']);
});
