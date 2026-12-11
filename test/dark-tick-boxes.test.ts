import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the one rule that starts with `selector {`, after `from`. */
function rule(selector: string, from = 0): string {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(start >= 0, `styles.css has no "${selector}" rule`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

const scheme = (body: string) => body.match(/(?:^|[;\s])color-scheme\s*:\s*([^;]+);/)?.[1].trim();

test('dark tick boxes: the dark theme sets the dark colour scheme for form controls', () => {
  assert.equal(scheme(rule(':root[data-theme="dark"]')), 'dark');
});

test('dark tick boxes: following a dark device sets it too, unless light was chosen', () => {
  const media = css.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(media >= 0);
  assert.equal(scheme(rule(':root:not([data-theme="light"])', media)), 'dark');
});

test('dark tick boxes: light mode keeps the light colour scheme', () => {
  assert.equal(scheme(rule(':root')), 'light');
});

test('dark tick boxes: the page sets no accent-color or appearance that would undo the scheme', () => {
  assert.doesNotMatch(css, /appearance\s*:\s*none/);
  assert.doesNotMatch(css, /accent-color/);
});
