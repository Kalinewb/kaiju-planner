import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The text between the braces of the one `@media (pointer: coarse)` block. */
function coarseBlock(): string {
  const start = css.indexOf('@media (pointer: coarse)');
  assert.ok(start >= 0, 'styles.css has no @media (pointer: coarse) block');
  const open = css.indexOf('{', start);
  for (let i = open, depth = 0; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error('the @media (pointer: coarse) block is not closed');
}

/** Split a selector list at its top-level commas, not the ones inside :where() or :is(). */
function selectors(list: string): string[] {
  const out = ['']; let depth = 0;
  for (const c of list) {
    if (c === '(') depth++; else if (c === ')') depth--;
    if (c === ',' && depth === 0) out.push(''); else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim());
}

const rules = [...coarseBlock().matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: selectors(m[1]), minHeight: /(?:^|;)\s*min-height:\s*(\d+)px/.exec(m[2])?.[1],
}));

for (const selector of [
  'button', 'select', 'textarea', 'summary', 'nav a', '[role="tablist"] > a',
  'input:where(:not([type="checkbox"], [type="radio"]))',
  'label:has(> input:where([type="checkbox"], [type="radio"]))',
]) {
  test(`touch targets: ${selector} is at least 44px tall on touch screens`, () => {
    const heights = rules.filter((r) => r.selectors.includes(selector) && r.minHeight).map((r) => Number(r.minHeight));
    assert.ok(heights.length > 0, `no min-height for ${selector}`);
    assert.ok(Math.min(...heights) >= 44, `${selector} is only ${Math.min(...heights)}px`);
  });
}

test('touch targets: mouse and trackpad layouts keep their compact size', () => {
  const outside = css.replace(coarseBlock(), '');
  assert.doesNotMatch(outside, /min-height:\s*44px/);
});

test('touch targets: no component forces a control below 44px on touch screens', () => {
  let checked = 0, sized = 0;
  for (const file of readdirSync(src).filter((f) => f.endsWith('.tsx'))) {
    for (const line of readFileSync(join(src, file), 'utf8').split('\n')) {
      if (/!(min-h|max-h)-/.test(line)) checked++;
      if (line.includes('pointer-coarse:!min-h-11')) sized++;
      // An important utility beats styles.css, so it needs its own touch size.
      if (/!(min-h|max-h)-/.test(line)) assert.match(line, /pointer-coarse:!min-h-11/, `${file}: ${line.trim().slice(0, 120)}`);
    }
  }
  // Without these, a renamed class or a moved helper would leave the loop above with nothing to check.
  assert.ok(checked >= 1, 'no line in web/src/*.tsx has an important min-h or max-h class, so nothing was checked');
  assert.ok(sized >= 1, 'no line in web/src/*.tsx has pointer-coarse:!min-h-11');
});
