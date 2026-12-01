import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The colour variables of the one rule that starts with `selector {`, after `from`. */
function variables(selector: string, from = 0): Record<string, string> {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(from >= 0 && start >= 0, `styles.css has no "${selector}" rule`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const light = variables(':root');
const dark = variables(':root[data-theme="dark"]');
const systemDark = variables(':root:not([data-theme="light"])', css.indexOf('@media (prefers-color-scheme: dark)'));

/** WCAG 2.x relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `"${hex}" is not a #rrggbb colour`);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const surfaces = ['bg', 'panel', 'sunken'];
const pairs: [text: string, background: string][] = [
  ...['fg', 'muted'].flatMap((t) => surfaces.map((b): [string, string] => [t, b])),
  ...['ok', 'warn', 'bad', 'accent', 'ai'].flatMap((t) => [`${t}-soft`, ...surfaces].map((b): [string, string] => [t, b])),
  ['accent-fg', 'accent'],
  ['muted', 'accent-soft'], // the selected Search result
];

test('contrast: the formula gives the WCAG ratios', () => {
  assert.equal(contrast('#000000', '#ffffff').toFixed(2), '21.00');
  assert.equal(contrast('#777777', '#ffffff').toFixed(2), '4.48');
});

test('contrast: the chosen dark theme and the system dark theme use the same colours', () => {
  assert.deepEqual(systemDark, dark);
});

for (const [theme, colours] of [['light', light], ['dark', dark]] as const) {
  test(`contrast: ${theme} theme text meets WCAG AA (4.5:1) on every background it is used on`, () => {
    const failing = pairs.flatMap(([text, background]) => {
      assert.ok(colours[text] && colours[background], `${theme} theme lacks --${text} or --${background}`);
      const ratio = contrast(colours[text], colours[background]);
      return ratio >= 4.5 ? [] : [`--${text} ${colours[text]} on --${background} ${colours[background]} is ${ratio.toFixed(2)}:1`];
    });
    assert.deepEqual(failing, []);
  });

  test(`contrast: ${theme} theme form field borders meet WCAG AA (3:1)`, () => {
    const failing = surfaces.flatMap((background) => {
      assert.ok(colours.field && colours[background], `${theme} theme lacks --field or --${background}`);
      const ratio = contrast(colours.field, colours[background]);
      return ratio >= 3 ? [] : [`--field ${colours.field} on --${background} ${colours[background]} is ${ratio.toFixed(2)}:1`];
    });
    assert.deepEqual(failing, []);
  });
}
