// "Download as a file" for a brief or a design: a readable file name in any language, and one download helper that
// waits before it forgets the file, so browsers that ask first can still read it.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { downloadFile, exportFileName, markdownFileName } from '../web/src/export-file.ts';

const src = (name: string) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

test('accented and non-Latin titles keep their letters and numbers', () => {
  assert.equal(markdownFileName('brief', 'Éxport às PDF'), 'brief-éxport-às-pdf.md');
  assert.equal(markdownFileName('brief', 'Éxport'.normalize('NFD')), 'brief-éxport.md');
  assert.equal(markdownFileName('brief', 'Вход 2'), 'brief-вход-2.md');
  assert.equal(markdownFileName('ui-design', '登录 页面'), 'ui-design-登录-页面.md');
  assert.equal(markdownFileName('brief', 'हिन्दी'), 'brief-हिन्दी.md');
});

test('a title with nothing to keep falls back to a plain word', () => {
  for (const title of ['', '  ', '?! -- /\\ …', '❤️', '⚠️ ✔️']) {
    assert.equal(markdownFileName('brief', title), 'brief-untitled.md', JSON.stringify(title));
  }
});

test('punctuation and emoji leave no doubled or trailing dash and no invisible leftovers', () => {
  assert.equal(markdownFileName('brief', '  --Sign in: (again)!  '), 'brief-sign-in-again.md');
  assert.equal(markdownFileName('brief', '❤️ Favorites'), 'brief-favorites.md');
  assert.equal(markdownFileName('brief', 'Shop ⚠️'), 'brief-shop.md');
  assert.equal(exportFileName('Shop ⚠️', new Date('2026-01-02')), 'kaiju-planner-Shop-2026-01-02.json');
});

test('a very long title is cut to 60 characters without a trailing dash or a split letter', () => {
  assert.equal(markdownFileName('brief', 'a'.repeat(500)), `brief-${'a'.repeat(60)}.md`);
  assert.equal(markdownFileName('brief', `${'a'.repeat(59)} bcd`), `brief-${'a'.repeat(59)}.md`);
  assert.equal(markdownFileName('brief', '𠀋'.repeat(100)), `brief-${'𠀋'.repeat(60)}.md`);
  assert.equal(markdownFileName('brief', `${'a'.repeat(59)}q́`), `brief-${'a'.repeat(59)}.md`);
});

test('the address of the file is not revoked during the click', (t: TestContext) => {
  const revoked: string[] = [];
  let duringClick: number | undefined, name: string | undefined;
  const link = { download: '', click() { duringClick = revoked.length; name = this.download; }, remove() {} };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => link, body: { appendChild() {} } } });
  t.after(() => { if (had) Object.defineProperty(globalThis, 'document', had); else delete (globalThis as { document?: unknown }).document; });
  t.mock.method(URL, 'createObjectURL', () => 'blob:brief');
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  downloadFile(new Blob(['# Brief']), 'brief-x.md');
  assert.equal(name, 'brief-x.md');
  assert.equal(duringClick, 0);
  assert.deepEqual(revoked, []);
  t.mock.timers.tick(5 * 60_000);
  assert.deepEqual(revoked, ['blob:brief']);
});

test('the brief and the design use the shared helper and name, with no copy of their own', () => {
  for (const [file, kind] of [['features.tsx', 'brief'], ['designer.tsx', 'ui-design']]) {
    assert.doesNotMatch(src(file), /createObjectURL|revokeObjectURL/);
    assert.match(src(file), new RegExp(`downloadFile\\(new Blob\\(.*markdownFileName\\('${kind}', `));
  }
});
