import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast } from './colour-contrast.ts';

const root = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(root, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const structure = readFileSync(join(root, 'structure.tsx'), 'utf8');

/** The colour variables of the one rule that starts with `selector {`, after `from`. */
function variables(selector: string, from = 0): Record<string, string> {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(from >= 0 && start >= 0, `styles.css has no "${selector}" rule`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const rules = {
  light: variables(':root'),
  dark: variables(':root[data-theme="dark"]'),
  'system dark': variables(':root:not([data-theme="light"])', css.indexOf('@media (prefers-color-scheme: dark)')),
};

for (const [name, colours] of Object.entries(rules)) {
  test(`map lines: --map-line in the ${name} rule is at least 3:1 on every background`, () => {
    assert.ok(colours['map-line'], `the ${name} rule has no --map-line`);
    const failing = ['bg', 'panel', 'sunken'].flatMap((background) => {
      assert.ok(colours[background], `the ${name} rule has no --${background}`);
      const ratio = contrast(colours['map-line'], colours[background]);
      return ratio >= 3 ? [] : [`--map-line ${colours['map-line']} on --${background} ${colours[background]} is ${ratio.toFixed(2)}:1`];
    });
    assert.deepEqual(failing, []);
  });
}

test('map lines: the Map strokes its lines and box outlines with --map-line, never plain --line', () => {
  assert.ok(structure.includes('function MapView'), 'structure.tsx has MapView');
  const map = structure.slice(structure.indexOf('function MapView'));
  const strokes = [...map.matchAll(/stroke="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(strokes.includes('var(--map-line)'), 'some Map stroke uses var(--map-line)');
  assert.ok(!strokes.includes('var(--line)'), 'no Map stroke uses plain var(--line)');
  assert.doesNotMatch(map, /var\(--line\)/);
  assert.equal(strokes.filter((s) => s === 'var(--map-line)').length, 2, 'both the connecting lines and the box outlines');
});
