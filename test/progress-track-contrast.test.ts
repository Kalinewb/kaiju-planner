// The empty part of a progress bar must show against the card in light and dark.
// Its colour is read from web/src/ui.tsx and web/src/styles.css, not copied here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast } from './colour-contrast.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const ui = readFileSync(join(src, 'ui.tsx'), 'utf8');

const themes = ([['light', ':root {'], ['dark', ':root[data-theme="dark"] {'], ['system dark', ':root:not([data-theme="light"]) {']] as const).map(([theme, rule]) => {
  const start = css.indexOf(rule);
  assert.ok(start >= 0, `styles.css has no "${rule}" rule`);
  const body = css.slice(start + rule.length, css.indexOf('}', start));
  return { theme, colours: Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])) };
});

/** The class after `bg-` on the progress bar's own element, which is its empty track. */
function trackVariable(): string {
  const line = ui.split('\n').find((l) => l.includes('role="progressbar"'));
  assert.ok(line, 'ui.tsx has no progress bar');
  const m = /\bbg-([\w-]+)/.exec(line);
  assert.ok(m, 'the progress bar has no track colour');
  return m[1];
}

test('progress bar: the empty track is not the sunken colour', () => {
  assert.notEqual(trackVariable(), 'sunken');
});

test('progress bar: the track shows against the card and the page, and the filled part against the track, in every theme', () => {
  const v = trackVariable();
  assert.match(css, new RegExp(`--color-${v}:\\s*var\\(--${v}\\)`), `Tailwind has no bg-${v} colour`);
  const failing: string[] = [];
  for (const { theme, colours } of themes) {
    assert.ok(colours[v], `${theme} theme lacks --${v}`);
    for (const [surface, min] of [['panel', 1.5], ['bg', 1.4], ['accent', 3]] as const) {
      const ratio = contrast(colours[v], colours[surface]);
      if (ratio < min) failing.push(`${theme}: --${v} on --${surface} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
    }
  }
  assert.deepEqual(failing, []);
});

test('progress bar: in dark the track is clearly more visible than the old sunken one', () => {
  const dark = themes[1].colours;
  assert.ok(contrast(dark[trackVariable()], dark.panel) >= 1.5);
  assert.ok(contrast(dark.sunken, dark.panel) < 1.1, 'the sunken colour is still almost the card colour');
});

test('progress bar: the track is the same in all three places the theme is written', () => {
  const [light, dark, system] = themes;
  const v = trackVariable();
  assert.equal(system.colours[v], dark.colours[v]);
  assert.notEqual(light.colours[v], dark.colours[v]);
});
