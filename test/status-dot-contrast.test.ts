// The status dots must be seen: at least 3:1 against every surface they sit on, in both themes.
// Their colours are read from web/src/structure.tsx and web/src/styles.css, not copied here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast } from './colour-contrast.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const structure = readFileSync(join(src, 'structure.tsx'), 'utf8');

/** The colour variables of each theme. The system dark rule is the third place they are written. */
const themes = ([['light', ':root {'], ['dark', ':root[data-theme="dark"] {'], ['system dark', ':root:not([data-theme="light"]) {']] as const).map(([theme, rule]) => {
  const start = css.indexOf(rule);
  assert.ok(start >= 0, `styles.css has no "${rule}" rule`);
  const body = css.slice(start + rule.length, css.indexOf('}', start));
  return { theme, colours: Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])) };
});

// Where a dot sits: the page, a card or table, a hovered or header row, and the open page's row in the side menu.
const SURFACES = ['bg', 'panel', 'sunken', 'accent-soft'];

/** The text of `const NAME: Record<string, string> = { ... };` in structure.tsx, as status -> value. */
function table(name: string): Record<string, string> {
  const m = new RegExp(`const ${name}: Record<string, string> = \\{([^}]*)\\}`).exec(structure);
  assert.ok(m, `structure.tsx has no ${name} table`);
  return Object.fromEntries([...m[1].matchAll(/(?:'([^']+)'|(\w+))\s*:\s*'([^']+)'/g)].map((x) => [x[1] ?? x[2], x[3]]));
}

const dots = table('DOT');
const fills = table('DOT_FILL');

test('status dots: every status the app offers has a dot colour', () => {
  const schema = readFileSync(join(import.meta.dirname, '..', 'shared', 'schema.ts'), 'utf8');
  const statuses = /PART_STATUSES = \[([^\]]*)\]/.exec(schema)![1].match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
  assert.ok(statuses.includes('Not started'));
  for (const status of statuses) {
    assert.ok(dots[status], `the Structure tree has no dot colour for "${status}"`);
    assert.ok(fills[status], `the component map has no colour for "${status}"`);
  }
});

test('status dots: the Not started dot has its own colour, not the border grey', () => {
  assert.equal(dots['Not started'], 'bg-idle');
  assert.equal(fills['Not started'], 'var(--idle)');
  assert.ok(!/DOT\[status\] \?\? 'bg-line'/.test(structure) && !/DOT_FILL\[p\.status\] \?\? 'var\(--line\)'/.test(structure), 'a dot with no known status falls back to the border grey');
});

test('status dots: each colour is at least 3:1 on every surface, in light and dark', () => {
  const failing: string[] = [];
  for (const [status, cls] of Object.entries(dots)) {
    const variable = cls.replace(/^bg-/, '');
    for (const { theme, colours } of themes) {
      assert.ok(colours[variable], `${theme} theme lacks --${variable}`);
      for (const surface of SURFACES) {
        assert.ok(colours[surface], `${theme} theme lacks --${surface}`);
        const ratio = contrast(colours[variable], colours[surface]);
        if (ratio < 3) failing.push(`${status}: ${theme} --${variable} on --${surface} is ${ratio.toFixed(2)}:1, needs 3:1`);
      }
    }
  }
  assert.deepEqual(failing, []);
});

test('status dots: the component map uses the same colours as the tree', () => {
  for (const [status, cls] of Object.entries(dots)) assert.equal(fills[status], `var(--${cls.replace(/^bg-/, '')})`, `"${status}" has a different colour on the map`);
});

test('status dots: the Not started colour is the same in all three places the theme is written', () => {
  const [light, dark, system] = themes;
  assert.equal(system.colours.idle, dark.colours.idle);
  assert.notEqual(light.colours.idle, dark.colours.idle);
  assert.match(css, /--color-idle:\s*var\(--idle\)/, 'Tailwind has no bg-idle colour');
});
