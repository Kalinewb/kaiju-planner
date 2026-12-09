import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', 'web', 'src');
const read = (f: string) => readFileSync(join(src, f), 'utf8');
const css = read('styles.css');

/** The text inside the `@media (prefers-reduced-motion: no-preference) { ... }` blocks. */
function motionBlocks(text: string): string[] {
  const out: string[] = [];
  const re = /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 1, i = re.lastIndex;
    while (depth && i < text.length) { if (text[i] === '{') depth++; else if (text[i] === '}') depth--; i++; }
    out.push(text.slice(re.lastIndex, i - 1));
  }
  return out;
}
const inside = motionBlocks(css).join('\n');
const outside = motionBlocks(css).reduce((rest, b) => rest.replace(b, ''), css);
const classes = ['enter-layer', 'enter-panel', 'enter-menu', 'enter-question', 'enter-toast'];

test('motion: the entrance classes and keyframes exist only inside a no-preference block', () => {
  for (const c of classes) {
    assert.match(inside, new RegExp(`\\.${c}\\s*\\{`), `${c} is missing from the no-preference block`);
    assert.ok(!outside.includes(`.${c}`), `${c} is used outside the no-preference block`);
  }
  assert.ok(!/@keyframes/.test(outside), 'a keyframe sits outside the no-preference block');
  assert.ok(!/\banimation\b|\btransition\b/.test(outside.replace(/\/\*[\s\S]*?\*\//g, '')), 'motion outside the block');
});

test('motion: every duration is 200 ms or less', () => {
  const times = [...inside.matchAll(/(\d*\.?\d+)(ms|s)\b/g)].map((m) => Number(m[1]) * (m[2] === 's' ? 1000 : 1));
  assert.ok(times.length >= classes.length);
  for (const t of times) assert.ok(t <= 200, `${t} ms is longer than 200 ms`);
});

test('motion: Drawer, Confirm, the phone menu and its layer, and ToastHost each use one', () => {
  const ui = read('ui.tsx');
  const drawer = /export function Drawer\([\s\S]*?\n}\n/.exec(ui)![0];
  const confirm = /export function Confirm\([\s\S]*?\n}\n/.exec(ui)![0];
  assert.match(drawer, /enter-layer/); assert.match(drawer, /enter-panel/);
  assert.match(confirm, /enter-layer/); assert.match(confirm, /enter-question/);
  const app = read('App.tsx');
  assert.match(app, /enter-menu/);
  assert.match(app, /enter-layer[^"]*md:hidden/);
  assert.match(read('toast.tsx'), /enter-toast/);
});

test('motion: only opacity and transform move, never display or visibility, and the design preview stays still', () => {
  assert.ok(!/\b(display|visibility)\b/.test(inside.replace(/\/\*[\s\S]*?\*\//g, '')), 'display or visibility in a motion rule');
  for (const f of inside.matchAll(/(?:from|to)\s*\{([^}]*)\}/g)) {
    for (const prop of f[1].split(';').map((p) => p.split(':')[0].trim()).filter(Boolean)) assert.ok(['opacity', 'transform'].includes(prop), `${prop} is animated`);
  }
  assert.match(inside, /\.design-preview[^{]*\{\s*animation:\s*none/);
});

test('motion: every dialog fades in', () => {
  const files = readdirSync(src).filter((f) => f.endsWith('.tsx'));
  let seen = 0;
  for (const f of files) {
    for (const line of read(f).split('\n')) {
      if (!/role="dialog"/.test(line) || !/fixed inset-0/.test(line)) continue;
      seen++;
      assert.ok(/enter-layer/.test(line), `${f}: a full-screen dialog has no enter-layer`);
    }
    for (const line of read(f).split('\n')) {
      if (/role="dialog"/.test(line) && !/fixed inset-0/.test(line)) assert.match(line, /enter-panel/, `${f}: a dialog panel has no enter-panel`);
    }
  }
  assert.ok(seen >= 5, `only ${seen} full-screen dialogs found`);
});
