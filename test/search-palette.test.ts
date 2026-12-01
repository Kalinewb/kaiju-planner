import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { searchNote } from '../web/src/search-note.ts';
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
const FAILED = 'Search is not working right now. Check your connection, then try again.';
const note = (query: string, busy = false, failed = false, count = 0) => searchNote({ query, busy, failed, count });

test('search note: under two letters, it says how to search, whatever else is going on', () => {
  for (const query of ['', 'a', ' a ']) assert.equal(note(query, true, true), HINT, query);
});

test('search note: a running search says Searching…, also over an earlier failure or earlier results', () => {
  assert.equal(note('ab', true), 'Searching…');
  assert.equal(note('ab', true, true), 'Searching…');
  assert.equal(note('ab', true, false, 3), 'Searching…');
});

test('search note: a failed search says what happened and what to do', () => {
  assert.equal(note('ab', false, true), FAILED);
});

test('search note: Nothing found only after a finished search with no results', () => {
  assert.equal(note('ab'), 'Nothing found.');
});

test('search note: results need no note', () => {
  assert.equal(note('ab', false, false, 1), null);
});

/** Search on screen, with each request held until the test answers it. */
async function openSearch(t: TestContext) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(CommandPalette, { open: true, onClose() {} })), () => []);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: { url: string; answer: (titles: string[]) => Promise<void>; reply: (body: string) => Promise<void>; drop: () => Promise<void> }[] = [];
  globalThis.fetch = ((url: string) => new Promise<Response>((resolve, reject) => {
    const settle = (f: () => void) => act(async () => { f(); await new Promise<void>((done) => setImmediate(done)); });
    asked.push({
      url,
      answer: (titles) => settle(() => resolve(new Response(JSON.stringify(titles.map((title) => ({ id: title, kind: 'feature', project_id: 'p', title, data: {} })))))),
      reply: (body) => settle(() => resolve(new Response(body))),
      drop: () => settle(() => reject(new TypeError('fetch failed'))),
    });
  })) as typeof fetch;
  const input = box.all().find((n) => n.nodeName === 'INPUT')!;
  const props = () => (input as any)[Object.keys(input).find((k) => k.startsWith('__reactProps$'))!];
  const status = () => {
    const lines = box.all().filter((n) => n.attributes.role === 'status');
    assert.equal(lines.length, 1);
    return lines[0].textContent;
  };
  return {
    asked, status,
    typed: () => props().value as string,
    type: (value: string) => act(async () => props().onChange({ target: { value } })),
    wait: (ms = 180) => act(async () => t.mock.timers.tick(ms)),
    results: () => box.all().filter((n) => n.attributes.role === 'option').map((n) => n.textContent),
  };
}

test('search: says Searching… from the first keystroke until the answer, then Nothing found', async (t) => {
  const s = await openSearch(t);
  assert.equal(s.status(), HINT);
  await s.type('ab');
  assert.equal(s.status(), 'Searching…');
  await s.wait(179);
  assert.equal(s.asked.length, 0);
  await s.wait(1);
  assert.equal(s.asked.length, 1);
  assert.equal(s.status(), 'Searching…');
  await s.asked[0].answer([]);
  assert.equal(s.status(), 'Nothing found.');
  await s.type('abc');
  assert.equal(s.status(), 'Searching…');
});

test('search: results are listed with no note', async (t) => {
  const s = await openSearch(t);
  await s.type('ab');
  await s.wait();
  await s.asked[0].answer(['Login']);
  assert.equal(s.status(), '');
  assert.equal(s.results().length, 1);
});

test('search: a failure says so, keeps what was typed, drops older results, and typing tries again', async (t) => {
  const s = await openSearch(t);
  await s.type('ab');
  await s.wait();
  await s.asked[0].answer(['Login']);
  await s.type('abc');
  await s.wait();
  await s.asked[1].drop();
  assert.equal(s.status(), FAILED);
  assert.equal(s.typed(), 'abc');
  assert.deepEqual(s.results(), []);
  // A space leaves the words searched for the same, and still asks again.
  await s.type('abc ');
  assert.equal(s.status(), 'Searching…');
  await s.wait();
  await s.asked[2].answer(['Login']);
  assert.equal(s.status(), '');
});

test('search: an answer that is not a list says search is not working, instead of searching for ever', async (t) => {
  const s = await openSearch(t);
  for (const [i, body] of ['', '{}'].entries()) {
    await s.type(`ab${i}`);
    await s.wait();
    await s.asked[i].reply(body);
    assert.equal(s.status(), FAILED, `body ${JSON.stringify(body)}`);
    assert.equal(s.typed(), `ab${i}`);
  }
});

test('search: a late answer to older text is ignored', async (t) => {
  const s = await openSearch(t);
  await s.type('ab');
  await s.wait();
  await s.type('abc');
  await s.wait();
  await s.asked[1].answer(['Newer']);
  await s.asked[0].drop();
  assert.equal(s.status(), '');
  assert.match(s.results().join(), /Newer/);
});

test('search: a failed search is not turned into an empty list on its own', () => {
  const source = readFileSync(new URL('../web/src/palette.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /catch\(\(\) => setRows\(\[\]\)\)/);
  assert.match(source, /finish\(\[\], true\)/);
});
