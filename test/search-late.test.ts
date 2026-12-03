import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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
const page: string = '../web/src/palette.tsx';
const { CommandPalette } = await import(page);

const HINT = 'Type at least two letters. Arrow keys to choose, Enter to open.';

/** The real Search on screen, which can be closed and opened again, with each search held until the test answers it. */
async function openSearch(t: TestContext) {
  let setOpen!: (open: boolean) => void;
  let path = '';
  function Screen() {
    const [open, set] = useState(true);
    setOpen = set;
    path = useLocation().pathname;
    return createElement(CommandPalette, { open, onClose: () => set(false) });
  }
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Screen)), () => []);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: { answer: (ids: string[]) => Promise<void>; drop: () => Promise<void> }[] = [];
  globalThis.fetch = ((url: string) => {
    // Opening Search also reads the project names.
    if (!url.includes('q=')) return Promise.resolve(new Response('[]'));
    return new Promise<Response>((resolve, reject) => {
      const settle = (f: () => void) => act(async () => { f(); await new Promise<void>((done) => setImmediate(done)); });
      asked.push({
        answer: (ids) => settle(() => resolve(new Response(JSON.stringify(ids.map((id) => ({ id, kind: 'feature', project_id: 'p', title: id, data: {} })))))),
        drop: () => settle(() => reject(new TypeError('fetch failed'))),
      });
    });
  }) as typeof fetch;
  const input = () => {
    const node: any = box.all().find((n) => n.nodeName === 'INPUT')!;
    return node[Object.keys(node).find((k) => k.startsWith('__reactProps$'))!];
  };
  const type = (value: string) => act(async () => input().onChange({ target: { value } }));
  const wait = () => act(async () => t.mock.timers.tick(180));
  return {
    asked, type, wait,
    /** Types the text and waits until it has been sent. */
    search: async (value: string) => { await type(value); await wait(); },
    enter: () => act(async () => input().onKeyDown({ key: 'Enter', preventDefault() {} })),
    reopen: async () => { await act(async () => setOpen(false)); await act(async () => setOpen(true)); },
    path: () => path,
    status: () => box.all().find((n) => n.attributes.role === 'status')!.textContent,
    results: () => box.all().filter((n) => n.attributes.role === 'option').map((n) => n.textContent.replace(/Feature.*$/, '')),
  };
}

test('search: answers arriving out of order leave the newest results', async (t) => {
  const s = await openSearch(t);
  await s.search('ab');
  await s.search('abc');
  await s.asked[1].answer(['newer']);
  await s.asked[0].answer(['older']);
  assert.deepEqual(s.results(), ['newer']);
  assert.equal(s.status(), '');
});

test('search: a late failure does not clear the newest results', async (t) => {
  const s = await openSearch(t);
  await s.search('ab');
  await s.search('abc');
  await s.asked[1].answer(['newer']);
  await s.asked[0].drop();
  assert.deepEqual(s.results(), ['newer']);
  assert.equal(s.status(), '');
});

test('search: a late answer after the box is cleared shows nothing', async (t) => {
  for (const left of ['', 'a']) {
    await t.test(`left in the box: "${left}"`, async (t) => {
      const s = await openSearch(t);
      await s.search('ab');
      await s.type(left);
      await s.asked[0].answer(['older']);
      assert.deepEqual(s.results(), []);
      assert.equal(s.status(), HINT);
    });
  }
});

test('search: a late answer or failure after Search is closed and opened again shows nothing', async (t) => {
  const s = await openSearch(t);
  await s.search('ab');
  await s.search('abc');
  await s.reopen();
  await s.asked[0].answer(['older']);
  await s.asked[1].drop();
  assert.deepEqual(s.results(), []);
  assert.equal(s.status(), HINT);
});

test('search: an answer from the earlier opening is ignored even for the same text', async (t) => {
  const s = await openSearch(t);
  await s.search('ab');
  await s.reopen();
  await s.search('ab');
  await s.asked[0].answer(['older']);
  assert.deepEqual(s.results(), []);
  assert.equal(s.status(), 'Searching…');
});

test('search: Enter before the new answer opens nothing old, and afterwards opens the new first result', async (t) => {
  const s = await openSearch(t);
  await s.search('ab');
  await s.asked[0].answer(['older']);
  // Not sent yet.
  await s.type('abc');
  await s.enter();
  assert.equal(s.path(), '/');
  // Sent, not answered.
  await s.wait();
  await s.enter();
  assert.equal(s.path(), '/');
  await s.asked[1].answer(['newer', 'second']);
  await s.enter();
  assert.equal(s.path(), '/p/p/features/newer');
});
