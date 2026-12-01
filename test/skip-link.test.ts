// Keyboard users must be able to jump over the sidebar on every page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const app = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
const shell = app.slice(app.indexOf('function Shell()'));
const lines = shell.split('\n');
const skip = lines.find((l) => l.includes('Skip to content')) ?? '';
const classes = (l: string) => (/className="([^"]*)"/.exec(l)?.[1] ?? '').split(/\s+/);

test('skip link: exists and says what it does in plain words', () => {
  assert.ok(skip, 'App.tsx has no "Skip to content" link');
  assert.match(skip, /<a href="#main"/);
});

test('skip link: is the first focusable control, before the sidebar and the header', () => {
  const at = shell.indexOf('Skip to content');
  for (const later of ['<aside', '<header', '<nav', '<Button', '<NavLink', '<Link']) {
    assert.ok(shell.indexOf(later) > at, `${later} comes before the skip link`);
  }
});

test('skip link: hidden until focused, then visible and at least 44px tall', () => {
  const used = classes(skip);
  assert.ok(used.includes('sr-only'), 'it must be visually hidden until focused');
  for (const c of ['focus:not-sr-only', 'focus:min-h-11', 'focus:fixed', 'focus:z-50']) assert.ok(used.includes(c), `missing ${c}`);
});

test('skip link: moves focus to main, which can take focus but is not a Tab stop', () => {
  const main = lines.find((l) => l.includes('<main')) ?? '';
  assert.match(main, /id="main"/);
  assert.match(main, /tabIndex=\{-1\}/);
  assert.match(skip, /getElementById\('main'\)/);
  assert.match(skip, /\.focus\(\)/);
});

test('skip link: does not change the address, so routing is untouched', () => {
  assert.match(skip, /e\.preventDefault\(\)/);
  assert.doesNotMatch(skip, /navigate|history|location/);
});
