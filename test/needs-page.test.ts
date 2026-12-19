// "Needs you" shows drafts a page at a time, and must never approve a row you did not see without saying so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DRAFTS_PER_PAGE, allPicked, hiddenWarning, pageGroup, selection, toggleShown } from '../shared/needsPage.ts';

const rows = (n: number, prefix = 'd') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i + 1}` }));
const ids = (r: { id: string }[]) => r.map((x) => x.id);

test('needs page: a group shows at most 10 rows and counts the rest', () => {
  assert.equal(DRAFTS_PER_PAGE, 10);
  assert.deepEqual(pageGroup([]), { shown: [], hidden: 0 });
  for (const n of [1, 9, 10]) assert.deepEqual(pageGroup(rows(n)), { shown: rows(n), hidden: 0 });
  assert.deepEqual(pageGroup(rows(11)), { shown: rows(10), hidden: 1 });
  assert.deepEqual(pageGroup(rows(240)), { shown: rows(10), hidden: 230 });
});

test('needs page: a higher limit shows the next rows, in the same order', () => {
  assert.deepEqual(pageGroup(rows(25), 20), { shown: rows(20), hidden: 5 });
  assert.deepEqual(pageGroup(rows(25), 30), { shown: rows(25), hidden: 0 });
});

test('needs page: ticking a whole group never selects hidden rows', () => {
  const all = rows(25);
  const { shown } = pageGroup(all);
  const picked = toggleShown(new Set(), shown);
  assert.deepEqual([...picked], ids(shown));
  const s = selection(picked, all, shown);
  assert.equal(s.items.length, 10);
  assert.equal(s.hidden, 0);
});

test('needs page: after "Show more" the group box is unticked until the new rows are selected too', () => {
  const all = rows(15);
  const first = toggleShown(new Set(), pageGroup(all).shown);
  const more = pageGroup(all, 20).shown;
  assert.equal(allPicked(first, pageGroup(all).shown), true);
  assert.equal(allPicked(first, more), false);
  assert.equal(toggleShown(first, more).size, 15);
});

test('needs page: unticking a group leaves other groups and rows out of sight as they are', () => {
  const shown = rows(3);
  const before = new Set([...ids(shown), 'other', 'd9']);
  const after = toggleShown(before, shown);
  assert.deepEqual([...after], ['other', 'd9']);
  assert.equal(before.size, 5, 'the earlier selection is not changed in place');
});

test('needs page: a half ticked group is filled, not emptied, and an empty one is not ticked', () => {
  const shown = rows(3);
  assert.deepEqual([...toggleShown(new Set(['d2']), shown)].sort(), ['d1', 'd2', 'd3']);
  assert.equal(allPicked(new Set(), []), false);
});

test('needs page: selected rows that search, filters or paging put out of sight are counted', () => {
  const all = rows(30);
  const picked = new Set(['d1', 'd2', 'd15']);
  // d15 is past the first page.
  assert.deepEqual(selection(picked, all, pageGroup(all).shown), { items: [{ id: 'd1' }, { id: 'd2' }, { id: 'd15' }], hidden: 1 });
  // A search that matches only d2: the others stay selected, and are counted.
  assert.equal(selection(picked, all, [{ id: 'd2' }]).hidden, 2);
  // A search that matches nothing.
  assert.equal(selection(picked, all, []).hidden, 3);
});

test('needs page: filtering happens before paging, so a match far down the list is shown', () => {
  const all = rows(30);
  const match = all.filter((r) => r.id === 'd27');
  assert.deepEqual(pageGroup(match), { shown: [{ id: 'd27' }], hidden: 0 });
});

test('needs page: rows that are no longer drafts are not approved', () => {
  const left = rows(2);
  const s = selection(new Set(['d1', 'gone']), left, left);
  assert.deepEqual(ids(s.items), ['d1']);
  assert.equal(s.hidden, 0);
});

test('needs page: the question says how many selected rows are out of sight, in plain words', () => {
  assert.equal(hiddenWarning(0), '');
  assert.match(hiddenWarning(1), /^1 of them is not shown .* check it first, press Cancel/);
  assert.match(hiddenWarning(4), /^4 of them are not shown .* check them first, press Cancel/);
});

test('needs page: the screen uses these rules for what it lists, approves and rejects', () => {
  const src = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(src, /pageGroup\(items, limits\[k\]\)/);
  assert.match(src, /g\.shown\.map\(/);
  assert.match(src, /toggleShown\(s, g\.shown\)/);
  assert.match(src, /approveMany\(project\.id, selected\.items\.map\(/);
  assert.match(src, /reject\(rejectable\.items\)/);
  assert.match(src, /hiddenWarning\(selected\.hidden\)/);
  assert.match(src, /hiddenWarning\(rejectable\.hidden\)/);
  assert.match(src, /<Button [^\n]*min-h-11[^\n]*>Show more \(\{g\.hidden\} hidden\)<\/Button>/);
});

test('needs page: a question waiting in Chat is not called nothing waiting on a decision', async () => {
  const { registerHooks } = await import('node:module');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { MemoryRouter } = await import('react-router-dom');
  const ts = (await import('typescript')).default;
  const { openDb } = await import('../server/db.ts');
  const { Store } = await import('../server/store.ts');
  registerHooks({
    load(url, context, nextLoad) {
      if (!url.endsWith('.tsx')) return nextLoad(url, context);
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
      return { format: 'module', source, shortCircuit: true };
    },
  });
  const file: string = '../web/src/needs.tsx';
  const { NoDecisions } = await import(file);
  const text = (n: number) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(NoDecisions, { chatWaiting: n }))).replace(/<[^>]*>/g, '');

  // The server side: with Chat on, an undecided decision leaves `decide` and is listed in `chat_waiting`.
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const d = store.create({ kind: 'decision', project_id: pid, data: { name: 'Which database?' } });
  store.setStatus(d.id, 'Not decided');
  const on = store.attention(pid, { chat: true }) as { decide: unknown[]; chat_waiting?: unknown[] };
  assert.equal(on.decide.length, 0);
  assert.equal(on.chat_waiting!.length, 1);
  assert.match(text(on.chat_waiting!.length), /answered in Chat/);
  assert.ok(!text(on.chat_waiting!.length).includes('Nothing is waiting'));
  assert.match(text(2), /questions that are waiting are answered in Chat/);

  // Chat off: the question stays in `decide`, and with nothing waiting the page still says so.
  const off = store.attention(pid) as { decide: unknown[]; chat_waiting?: unknown[] };
  assert.equal(off.decide.length, 1);
  assert.equal(off.chat_waiting, undefined);
  assert.equal(text(0), 'Nothing is waiting on a decision.');

  // The screen uses it only for the empty list.
  const src = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(src, /a\.decide\.length === 0 \? <NoDecisions chatWaiting=\{a\.chat_waiting\?\.length \?\? 0\} \/>/);
});
