import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectHint, selectPlatform } from '../web/src/select-hint.ts';

test('a Mac is told to use Cmd, not Ctrl', () => {
  const hint = selectHint('mac');
  assert.match(hint, /Cmd/);
  assert.doesNotMatch(hint, /Ctrl/);
  assert.match(hint, /Shift/);
});

test('another computer is told to use Ctrl, not Cmd', () => {
  const hint = selectHint('desktop');
  assert.match(hint, /Ctrl/);
  assert.doesNotMatch(hint, /Cmd/);
  assert.match(hint, /Shift/);
});

test('a touch screen is told only what works: tap one element', () => {
  const hint = selectHint('touch');
  assert.match(hint, /tap/i);
  assert.doesNotMatch(hint, /Ctrl|Cmd|Shift|click|several|drag/i);
});

test('the platform comes from the pointer and the user agent', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  const linux = 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/130.0';
  assert.equal(selectPlatform({ coarse: false, userAgent: mac }), 'mac');
  assert.equal(selectPlatform({ coarse: false, userAgent: linux }), 'desktop');
  assert.equal(selectPlatform({ coarse: true, userAgent: mac }), 'touch');
});

test('the designer uses the hint instead of fixed words', () => {
  const src = readFileSync(new URL('../web/src/designer.tsx', import.meta.url), 'utf8');
  assert.match(src, /selectHint\(currentSelectPlatform\(\)\)/);
  assert.doesNotMatch(src, /Ctrl\/Shift-click/);
});
