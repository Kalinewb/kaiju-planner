import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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
const page: string = '../web/src/toast.tsx';
const { ToastHost, toast, dismiss, holdToast, releaseToast } = await import(page);

/** Draws the messages, then lets the test move the clock by hand. */
async function show(t: any) {
  const view = await draw(t, createElement(ToastHost), () => ({}));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => { for (let i = 1; i < 100; i++) dismiss(i); });
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  const say = async (text: string, opts?: object) => { let id = 0; await act(async () => { id = toast(text, opts); }); return id; };
  return { view, tick, say };
}

test('toast hold: a message with Undo is still listed 30 s after holdToast', async (t) => {
  const { view, tick, say } = await show(t);
  const id = await say('Deleted.', { action: { label: 'Undo', run() {} } });
  await tick(2000);
  await act(async () => holdToast(id));
  await tick(30_000);
  assert.match(view.textContent, /Deleted\./);
});

test('toast hold: after releaseToast it closes when the time it had left runs out, not before', async (t) => {
  const { view, tick, say } = await show(t);
  const id = await say('Deleted.', { action: { label: 'Undo', run() {} } });
  await tick(2000); // 8 s are left
  await act(async () => holdToast(id));
  await tick(30_000);
  await act(async () => releaseToast(id));
  await tick(7999);
  assert.match(view.textContent, /Deleted\./);
  await tick(1);
  assert.equal(view.textContent, '');
});

test('toast hold: with less than 3 s left, it gets 3 s', async (t) => {
  const { view, tick, say } = await show(t);
  const id = await say('Deleted.', { action: { label: 'Undo', run() {} } });
  await tick(9500);
  await act(async () => holdToast(id));
  await tick(60_000);
  await act(async () => releaseToast(id));
  await tick(2999);
  assert.match(view.textContent, /Deleted\./);
  await tick(1);
  assert.equal(view.textContent, '');
});

test('toast hold: a message that is not held still closes at 10 s or 4 s', async (t) => {
  const { view, tick, say } = await show(t);
  await say('Deleted.', { action: { label: 'Undo', run() {} } });
  await say('Saved.');
  await tick(3999);
  assert.match(view.textContent, /Saved\./);
  await tick(1);
  assert.doesNotMatch(view.textContent, /Saved\./);
  assert.match(view.textContent, /Deleted\./);
  await tick(5999);
  assert.match(view.textContent, /Deleted\./);
  await tick(1);
  assert.equal(view.textContent, '');
});

test('toast hold: an error that has no timer stays untouched by holdToast and releaseToast', async (t) => {
  const { view, tick, say } = await show(t);
  const id = await say('It did not save.', { tone: 'bad' });
  await act(async () => { holdToast(id); releaseToast(id); });
  await tick(600_000);
  assert.match(view.textContent, /It did not save\./);
});
