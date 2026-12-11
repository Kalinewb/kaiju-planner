// Where the pop-up messages go on a tablet: inside the sidebar's width, never over the page or a side panel.
import test from 'node:test';
import type { TestContext } from 'node:test';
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
const { ToastHost, toast, dismiss, aboveBar } = await import(page);

const src = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
/** Tailwind's spacing step and the md breakpoint, in rem. */
const STEP = 0.25, MD = 48;

/** Draws the messages on a screen that is, or is not, at least md wide. `bar` also draws a bar pinned to the bottom. */
async function show(t: TestContext, { wide, bar = false }: { wide: boolean; bar?: boolean }) {
  const had = (globalThis as any).matchMedia;
  (globalThis as any).matchMedia = (query: string) => ({ matches: query === `(min-width: ${MD}rem)` && wide });
  const el = createElement('div', { ref: (n: any) => { if (n) n.offsetHeight = 90; aboveBar(n); } });
  const view = await draw(t, createElement('div', null, bar && el, createElement(ToastHost)), () => ({}));
  t.after(() => { for (let i = 1; i < 100; i++) dismiss(i); aboveBar(null); (globalThis as any).matchMedia = had; });
  const say = (text: string, opts?: Record<string, unknown>) => act(async () => { toast(text, opts); });
  const box = () => view.all().find((n: any) => n.attributes['aria-live'] === 'polite')!;
  const messages = () => view.all().filter((n: any) => n.attributes.class?.includes('enter-toast'));
  return { say, box, messages };
}

test('toast placement: from md up the messages end inside the sidebar, so they cover nothing on the page', async (t) => {
  const view = await show(t, { wide: true });
  await view.say('Saved.');
  const classes: string = view.box().attributes.class!;
  const sidebar = /<aside [^\n]*?\bw-(\d+)\b[^\n]*?\bmd:flex\b/.exec(src('App.tsx'));
  assert.ok(sidebar, 'the sidebar lost its width or no longer shows from md up');
  const left = /(?:^| )left-(\d+)(?: |$)/.exec(classes);
  const width = /(?:^| )md:max-w-\[([\d.]+)rem\](?: |$)/.exec(classes);
  assert.ok(left && width, `the messages have no width limit from md up: ${classes}`);
  assert.ok(Number(left[1]) * STEP + Number(width[1]) <= Number(sidebar[1]) * STEP, 'the messages reach past the sidebar');
});

test('toast placement: a side panel starts at or right of the sidebar edge on every md screen', () => {
  // The panel is on the right and at most max-w-lg (32rem), so on the narrowest md screen it starts at 16rem.
  assert.match(src('ui.tsx'), /<div ref=\{panel\} data-panel [^\n]*\bw-full max-w-lg\b/);
  const sidebar = Number(/<aside [^\n]*?\bw-(\d+)\b/.exec(src('App.tsx'))![1]) * STEP;
  assert.ok(MD - 32 >= sidebar);
});

test('toast placement: several messages share one scrolling stack that takes at most half the height', async (t) => {
  const view = await show(t, { wide: true });
  for (let i = 1; i <= 6; i++) await view.say(`It did not save (${i}).`, { tone: 'bad' });
  assert.equal(view.messages().length, 6);
  const classes: string = view.box().attributes.class!;
  const height = /(?:^| )md:max-h-\[(\d+)dvh\](?: |$)/.exec(classes);
  assert.ok(height && Number(height[1]) <= 50, `the stack has no height limit from md up: ${classes}`);
  assert.match(classes, /\boverflow-y-auto\b/);
});

test('toast placement: from md up the Needs you bar does not move or stretch the messages, which are beside it', async (t) => {
  const view = await show(t, { wide: true, bar: true });
  await view.say('Said no to 2 items.');
  assert.ok(!(view.box() as any).style.bottom);
  assert.ok(!(view.box() as any).style.maxHeight, 'an inline height would undo the limit');
});

test('toast placement: below md the messages still sit above the Needs you bar', async (t) => {
  const view = await show(t, { wide: false, bar: true });
  await view.say('Said no to 2 items.');
  assert.equal((view.box() as any).style.bottom, 'calc(90px + 1.5rem)');
});

test('toast placement: in the narrow column a message with a button puts its text on a row of its own', async (t) => {
  const view = await show(t, { wide: true });
  await view.say('Deleted “Pond”.', { action: { label: 'Undo', run() {} } });
  await view.say('Saved.');
  const [undo, plain] = view.messages();
  const text = (m: any) => m.childNodes.find((n: any) => n.nodeName === 'SPAN').attributes.class as string;
  assert.match(undo.attributes.class!, /\bmd:flex-wrap\b/);
  assert.match(text(undo), /\bmd:basis-full\b/);
  assert.doesNotMatch(plain.attributes.class!, /\bmd:flex-wrap\b/);
  assert.doesNotMatch(text(plain), /\bmd:basis-full\b/);
});
