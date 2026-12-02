// The light/dark button's spoken name is the word it shows ("Light" or "Dark"), on desktop and in the phone menu,
// so someone using voice control can say what they see. The ☀/☾ symbol is hidden from screen readers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const helper = src.slice(src.indexOf('function useTheme()'), src.indexOf('\n}\n', src.indexOf('function useTheme()')));

test('the shared theme helper names the button with the visible word and hides the symbol', () => {
  assert.match(helper, /<span aria-hidden="true">\{t === 'dark' \? '☀' : '☾'\}<\/span>/);
  assert.match(helper, /t === 'dark' \? 'Light' : 'Dark'/);
  assert.doesNotMatch(helper, /Light mode|Dark mode/);
});

test('both buttons use the shared label and carry no different aria-label', () => {
  const uses = src.split('\n').filter((l) => l.includes('onClick={theme.flip}'));
  assert.equal(uses.length, 2, 'desktop and phone buttons');
  for (const l of uses) {
    assert.ok(l.includes('{theme.label}'), l);
    assert.ok(!l.includes('aria-label'), l);
  }
  assert.ok(!src.includes('Switch between light and dark'));
  assert.ok(!src.includes('theme.short'));
});
