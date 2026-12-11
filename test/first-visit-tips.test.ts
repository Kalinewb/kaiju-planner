// The Tips line: what it says, where it is shown, that closing it is remembered, and that it works without storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/tips-line.tsx';
const { TipsLine, TipsView, TIPS, tipsKey } = await import(file);

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }), IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };
function useStorage(t: T, value: unknown) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete (globalThis as any).localStorage; });
}
function memory(t: T, start: [string, string][] = []) {
  const saved = new Map(start);
  useStorage(t, { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } });
  return saved;
}

async function mount(t: T, pid: string) {
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  let drawn = true;
  t.after(async () => { if (drawn) { drawn = false; await act(async () => root.unmount()); } });
  await act(async () => root.render(createElement(TipsLine, { pid })));
  const close = async () => {
    const n = box.all().find((x: any) => x.nodeName === 'BUTTON' && x.attributes?.['aria-label'] === 'Close tips');
    assert.ok(n, `no close button: ${box.textContent}`);
    const props = (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => props.onClick({ preventDefault() {}, stopPropagation() {} }));
  };
  return { text: () => box.textContent as string, close };
}

const html = renderToStaticMarkup(createElement(TipsView, { onClose() {}, shortcut: 'Ctrl K' }));

test('tips: one short sentence-case line that names search, the Table and Map views and moving components', () => {
  assert.match(TIPS, /Search/);
  assert.match(TIPS, /Table/);
  assert.match(TIPS, /Map/);
  assert.match(TIPS, /move a component/);
  assert.ok(TIPS.length <= 160, `too long: ${TIPS.length}`);
  assert.equal((html.match(/<p\b/g) ?? []).length, 1, 'one line of text');
  assert.doesNotMatch(html, /<(ul|ol|li|h\d)\b/);
  // Sentence case: capital only at the start of a sentence or for a name the page shows.
  const words = TIPS.replace(/\.\s*$/, '').split(/\.\s+|\s+/);
  const shown = new Set(['Search', 'Structure', 'Tree', 'Table', 'Map', 'Use']);
  for (const w of words) if (/^[A-Z]/.test(w)) assert.ok(shown.has(w.replace(/[^A-Za-z]/g, '')), `capital: ${w}`);
});

test('tips: every place it names exists in the app', () => {
  const read = (f: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', f), 'utf8');
  assert.match(read('App.tsx'), /aria-label="Search everything"/);
  assert.match(read('structure.tsx'), /\{ value: 'table', label: 'Table' \}, \{ value: 'map', label: 'Map' \}/);
  assert.match(read('structure.tsx'), /<Button variant="ghost" onClick=\{onMove\} aria-label=\{`Move \$\{p\.title\}`\}>Move<\/Button>/);
});

test('tips: the keyboard shortcut is hidden on touch screens and phones; the words never mention keys', () => {
  const hint = html.match(/<span class="([^"]*)"> Press <kbd/)?.[1] ?? '';
  assert.match(hint, /pointer-coarse:hidden/);
  assert.match(hint, /max-sm:hidden/);
  assert.doesNotMatch(TIPS, /Ctrl|⌘|shortcut|press|key/i);
  assert.match(html, />Ctrl K</);
});

test('tips: the close control is a named button at least 44 px square', () => {
  const close = html.match(/<button\b[^>]*>/)?.[0] ?? '';
  assert.match(close, /type="button"/);
  assert.match(close, /aria-label="Close tips"/);
  const classes = close.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
  assert.ok(classes.includes('min-h-11') && classes.includes('min-w-11'), close);
  assert.doesNotMatch(close, /max-sm:hidden|pointer-fine:|hidden/);
});

test('tips: the line wraps inside a 360 px phone and is left off paper', () => {
  const box = html.match(/<div\b[^>]*>/)?.[0] ?? '';
  assert.match(box, /min-w-0/);
  assert.match(box, /print:hidden/);
  assert.match(html, /<p class="[^"]*min-w-0[^"]*break-words/);
  assert.doesNotMatch(html, /whitespace-nowrap/);
});

test('tips: shown on a first visit, and closing it is remembered for that project only', async (t) => {
  const saved = memory(t);
  const first = await mount(t, 'p1');
  assert.match(first.text(), /Tips/);
  await first.close();
  assert.equal(first.text(), '');
  assert.equal(saved.get(tipsKey('p1')), '1');
  const again = await mount(t, 'p1');
  assert.equal(again.text(), '', 'still closed on the next visit');
  const other = await mount(t, 'p2');
  assert.match(other.text(), /Tips/, 'another project starts with the line');
});

test('tips: a closed line stays closed when the browser had it saved already', async (t) => {
  memory(t, [[tipsKey('p1'), '1']]);
  assert.equal((await mount(t, 'p1')).text(), '');
});

test('tips: with storage that refuses to read or write the line still shows and still closes', async (t) => {
  const refuse = () => { throw new Error('blocked'); };
  useStorage(t, { getItem: refuse, setItem: refuse });
  const tips = await mount(t, 'p1');
  assert.match(tips.text(), /Tips/);
  await tips.close();
  assert.equal(tips.text(), '');
});

test('tips: with no storage at all the line still shows and still closes', async (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('no storage'); } });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete (globalThis as any).localStorage; });
  const tips = await mount(t, 'p1');
  assert.match(tips.text(), /Tips/);
  await tips.close();
  assert.equal(tips.text(), '');
});

test('tips: the project layout draws the line inside a project, above the page', () => {
  const app = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
  assert.match(app, /\{pid && project\.data && <TipsLine pid=\{pid\} \/>\}\s*\n\s*<AttentionContext\.Provider/);
});
