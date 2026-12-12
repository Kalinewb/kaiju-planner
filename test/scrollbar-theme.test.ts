import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the one rule that starts with `selector {`, searched after `from`. */
function rule(selector: string, from = 0): string {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(start >= 0, `styles.css has no "${selector}" rule`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

const themes: [name: string, body: string, scheme: string][] = [
  ['light (default)', rule(':root'), 'light'],
  ['dark chosen in the app (data-theme)', rule(':root[data-theme="dark"]'), 'dark'],
  ['dark from the system setting', rule(':root:not([data-theme="light"])', css.indexOf('@media (prefers-color-scheme: dark)')), 'dark'],
];

for (const [name, body, scheme] of themes) {
  test(`scroll bars: ${name} sets color-scheme ${scheme}`, () => {
    assert.match(body, new RegExp(`color-scheme:\\s*${scheme}\\s*;`));
  });
  test(`scroll bars: ${name} colours the track and thumb from the theme variables`, () => {
    const m = body.match(/scrollbar-color:\s*var\(--([\w-]+)\)\s+var\(--([\w-]+)\)\s*;/);
    assert.ok(m, 'scrollbar-color must use two colour variables (thumb, then track)');
    for (const v of [m[1], m[2]]) assert.match(body, new RegExp(`--${v}:\\s*#`), `--${v} must be defined for this theme`);
  });
}
