import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function variables(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `styles.css has no "${selector}" rule`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const ui = readFileSync(join(src, 'ui.tsx'), 'utf8');
const chosen = /export const segmentClass = \(selected: boolean\) => selected \? '([^']*)'/.exec(ui)?.[1];
assert.ok(chosen, 'ui.tsx must export segmentClass(selected)');
const background = /(?:^|\s)bg-([\w-]+)/.exec(chosen)?.[1];
const text = /(?:^|\s)text-([\w-]+)/.exec(chosen)?.[1];

for (const [theme, colours] of [['light', variables(':root')], ['dark', variables(':root[data-theme="dark"]')]] as const) {
  test(`segmented control: the chosen option stands out from the track in the ${theme} theme`, () => {
    assert.ok(background && text && colours[background] && colours[text] && colours.sunken);
    assert.ok(contrast(colours[background], colours.sunken) >= 3, `--${background} on --sunken is ${contrast(colours[background], colours.sunken).toFixed(2)}:1`);
    assert.ok(contrast(colours[text], colours[background]) >= 4.5, `--${text} on --${background} is ${contrast(colours[text], colours[background]).toFixed(2)}:1`);
  });
}

test('segmented control: the old low-contrast chosen style is gone', () => {
  const found = readdirSync(src).filter((f) => /\.(tsx?|css)$/.test(f) && readFileSync(join(src, f), 'utf8').includes('bg-panel font-medium shadow-sm'));
  assert.deepEqual(found, []);
});

test('segmented control: every switch uses segmentClass', () => {
  for (const f of ['quickadd.tsx', 'issues.tsx', 'design-tab.tsx', 'designer.tsx', 'structure.tsx']) {
    assert.match(readFileSync(join(src, f), 'utf8'), /import \{[^}]*\bsegmentClass\b[^}]*\} from '\.\/ui\.tsx'/, `${f} does not import segmentClass`);
  }
});
