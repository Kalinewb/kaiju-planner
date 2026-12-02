// The picture viewer must keep Save, Close and Delete on screen on short and sideways phones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const lines = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'looks.tsx'), 'utf8').split('\n');
const start = lines.findIndex((l) => l.startsWith('function Lightbox('));
const box = lines.slice(start);
const classes = (needle: string) => {
  const found = box.filter((l) => l.includes(needle));
  assert.equal(found.length, 1, `expected one line with ${needle}`);
  return /className="([^"]*)"/.exec(found[0])?.[1].split(/\s+/) ?? [];
};
const panel = classes('overflow-y-auto');

test('picture viewer fit: the panel can shrink and has a maximum height', () => {
  assert.ok(!panel.includes('shrink-0'), 'panel must not be shrink-0 on a phone');
  assert.ok(panel.some((c) => /^max-h-\[\d+dvh\]$/.test(c)), 'panel needs a max height in dvh');
  assert.ok(panel.includes('min-h-0'));
});

test('picture viewer fit: the panel scrolls inside itself', () => {
  assert.ok(panel.includes('overflow-y-auto'));
});

test('picture viewer fit: the picture area keeps a minimum height', () => {
  assert.ok(classes('/api/files/').some((c) => /^min-h-/.test(c) && c !== 'min-h-0'));
});

test('picture viewer fit: Save, Close and Delete stay at the bottom of the panel', () => {
  const row = classes('data-testid="picture-actions"');
  assert.ok(row.includes('sticky') && row.includes('bottom-0'));
  assert.ok(row.some((c) => c.startsWith('bg-')), 'sticky row needs a background');
});

test('picture viewer fit: side by side from md, and the dialog behaviour stays', () => {
  assert.ok(classes('role="dialog"').includes('md:flex-row'));
  assert.ok(panel.includes('md:w-80'));
  const src = box.join('\n');
  for (const part of ['aria-modal="true"', "e.key === 'Escape'", 'keepTabInside', 'onClick={close}', 'unsaved.leave']) assert.ok(src.includes(part), part);
});
