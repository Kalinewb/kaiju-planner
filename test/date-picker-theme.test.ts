import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the one rule that starts with `selector {`, after `from`. */
function rule(selector: string, from = 0): string {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(start >= 0, `index.css has no "${selector}" rule`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

const scheme = (body: string) => body.match(/(?:^|[;\s])color-scheme\s*:\s*([^;]+?)\s*(?:;|$)/)?.[1];

test('date picker theme: a date box is light by default', () => {
  assert.equal(scheme(rule('input[type="date"]')), 'light');
});

test('date picker theme: a date box is dark when dark is chosen', () => {
  assert.equal(scheme(rule(':root[data-theme="dark"] input[type="date"]')), 'dark');
});

test('date picker theme: a date box is dark when following a dark device, unless light was chosen', () => {
  const media = css.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(media >= 0, 'index.css has no dark device rule');
  assert.equal(scheme(rule(':root:not([data-theme="light"]) input[type="date"]', media)), 'dark');
});

test('date picker theme: the calendar button is shown at full strength', () => {
  assert.match(rule('input[type="date"]::-webkit-calendar-picker-indicator'), /opacity\s*:\s*1\b/);
});
