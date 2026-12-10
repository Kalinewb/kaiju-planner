import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../web/src/designer.tsx', import.meta.url), 'utf8');

/** The one line of designer.tsx that draws the control. */
function line(mark: string): string {
  const found = src.split('\n').filter((l) => l.includes(mark));
  assert.equal(found.length, 1, `expected one line with ${mark}, found ${found.length}`);
  return found[0];
}

/** The class text on that line that contains `classes`: a quoted string with the compact desktop size. */
function classes(mark: string, compact: string): string {
  const found = line(mark).match(/(['"])(?:(?!\1).)*\1/g)?.find((q) => q.includes(compact));
  assert.ok(found, `no class text with ${compact} near ${mark}`);
  return found;
}

for (const [name, mark, compact] of [
  ['icon picker "none"', "onChange(''); setOpen(false)", 'h-8 rounded border text-xs'],
  ['icon picker icons', 'ICONS.map((i)', 'glyph h-8 rounded border'],
  ['page tabs', 'title="Double-click to rename"', 'px-3 py-1.5 text-sm'],
  ['size presets', "['Compact', '280']", 'px-1 py-1.5 text-xs'],
  ['preview look tabs', 'Object.keys(THEMES).map', 'px-2.5 py-1 text-sm'],
  ['element list', 'onClick={() => addEl(d.type)}', 'px-2 py-1.5 text-left'],
  ['outline row', 'min-w-0 flex-1 break-words px-2 py-1', 'px-2 py-1 text-left'],
  ['outline move up', 'moveEl(i, -1)} aria-label', 'px-1 text-muted'],
  ['outline move down', 'moveEl(i, 1)} aria-label', 'px-1 text-muted'],
] as const) {
  test(`UI builder: ${name} is at least 44px on touch screens`, () => {
    const found = classes(mark, compact);
    assert.match(found, /pointer-coarse:min-h-11/);
    assert.match(found, /pointer-coarse:min-w-11/);
  });
}

test('UI builder: the icon picker has room for 44px columns on touch screens', () => {
  assert.match(line('aria-label="Placeholder icon"'), /pointer-coarse:grid-cols-5/);
});

test('UI builder: the preview look tabs wrap on a narrow screen', () => {
  assert.match(line('aria-label="Preview look"'), /flex-wrap/);
});

test('UI builder: the drawn preview keeps its own sizes', () => {
  const start = src.indexOf('function BackStrip');
  const end = src.indexOf('function IconPicker');
  assert.ok(start >= 0 && end > start, 'could not find the preview renderer');
  assert.doesNotMatch(src.slice(start, end), /pointer-coarse/);
});
