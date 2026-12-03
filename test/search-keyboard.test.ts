import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw, FakeNode } from './fake-page.ts';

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

/** Search on screen, finding the given records, with every call to scrollIntoView noted. */
async function openSearch(t: TestContext, ids: string[]) {
  const scrolled: { node: FakeNode; how: unknown }[] = [];
  const proto = FakeNode.prototype as unknown as { scrollIntoView?: (how: unknown) => void };
  proto.scrollIntoView = function (this: FakeNode, how: unknown) { scrolled.push({ node: this, how }); };
  t.after(() => { delete proto.scrollIntoView; });
  const box = await draw(t, createElement(MemoryRouter, null, createElement(CommandPalette, { open: true, onClose() {} })), () => []);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = (async () => new Response(JSON.stringify(ids.map((id) => ({ id, kind: 'feature', project_id: 'p', title: `Title ${id.slice(-1)}`, data: {} }))))) as typeof fetch;
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!];
  const input = () => box.all().find((n) => n.nodeName === 'INPUT')!;
  const options = () => box.all().filter((n) => n.attributes.role === 'option');
  await act(async () => props(input()).onChange({ target: { value: 'ti' } }));
  await act(async () => t.mock.timers.tick(180));
  await act(async () => new Promise<void>((done) => setImmediate(done)));
  return {
    box, scrolled, input, options,
    key: (key: string) => act(async () => props(input()).onKeyDown({ key, preventDefault() {} })),
    /** Moves the mouse onto a row, firing whichever pointer handlers it has. */
    point: (i: number) => act(async () => {
      const button: any = options()[i].childNodes[0];
      for (const name of ['onMouseEnter', 'onMouseOver', 'onMouseMove', 'onPointerEnter', 'onPointerMove']) props(button)[name]?.({});
    }),
    /** The row the input names, and the only one marked as chosen. */
    chosen: () => {
      const i = options().findIndex((o) => o.attributes.id === input().attributes['aria-activedescendant']);
      assert.deepEqual(options().map((o) => o.attributes['aria-selected']), options().map((_, n) => String(n === i)));
      return i;
    },
  };
}

const IDS = ['rec-1', 'rec-2', 'rec-3'];

test('search keyboard: the input and the list are linked as a combobox', async (t) => {
  const s = await openSearch(t, IDS);
  const list = s.box.all().find((n) => n.attributes.role === 'listbox')!;
  assert.equal(s.input().attributes.role, 'combobox');
  assert.equal(s.input().attributes['aria-expanded'], 'true');
  assert.ok(list.attributes.id);
  assert.equal(s.input().attributes['aria-controls'], list.attributes.id);
  assert.equal(s.options().length, 3);
  assert.equal(s.chosen(), 0);
});

test('search keyboard: ArrowDown and ArrowUp scroll the newly chosen row into view and name it', async (t) => {
  const s = await openSearch(t, IDS);
  assert.equal(s.scrolled.length, 0);
  // Past each end the choice stays, and is brought back into view.
  for (const [key, row] of [['ArrowDown', 1], ['ArrowDown', 2], ['ArrowDown', 2], ['ArrowUp', 1], ['ArrowUp', 0], ['ArrowUp', 0]] as const) {
    const before: number = s.scrolled.length;
    await s.key(key);
    assert.equal(s.chosen(), row, key);
    assert.equal(s.scrolled.length, before + 1, key);
    assert.ok(s.scrolled[before].node === s.options()[row], key);
    assert.deepEqual(s.scrolled[before].how, { block: 'nearest' });
  }
});

test('search keyboard: pointing with the mouse chooses a row without scrolling', async (t) => {
  const s = await openSearch(t, IDS);
  await s.point(2);
  assert.equal(s.chosen(), 2);
  assert.equal(s.scrolled.length, 0);
});

test('search keyboard: with no results nothing is named, and the arrows do no harm', async (t) => {
  const s = await openSearch(t, []);
  for (const key of ['ArrowDown', 'ArrowUp']) {
    await s.key(key);
    assert.equal(s.input().attributes['aria-activedescendant'], undefined);
    assert.equal(s.input().attributes['aria-expanded'], 'false');
  }
  assert.equal(s.scrolled.length, 0);
});

test('search keyboard: record ids are never shown as text', async (t) => {
  const s = await openSearch(t, IDS);
  assert.doesNotMatch(s.box.textContent, /rec-/);
});
