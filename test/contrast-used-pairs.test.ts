// Checks the colour pairs the app really uses, found in the source, in light and dark.
// contrast.test.ts keeps the hand-written list of the pairs that must always hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { contrast } from './colour-contrast.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// contrast.test.ts checks that the system dark theme matches the chosen one, so these two are enough.
const themes = ([['light', ':root {'], ['dark', ':root[data-theme="dark"] {']] as const).map(([theme, rule]) => {
  const start = css.indexOf(rule);
  assert.ok(start >= 0, `styles.css has no "${rule}" rule`);
  const body = css.slice(start + rule.length, css.indexOf('}', start));
  return { theme, colours: Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])) };
});

const surfaces = ['bg', 'panel', 'sunken'];

/** Dots that are allowed to be faint, by the name they are listed under. */
const FAINT_DOTS = new Set([
  // bg-line is about 1.25:1. K-349 puts this status's meaning in words, so the colour carries nothing on its own.
  'Not started',
]);

interface Found { where: string; name: string; classes: string }

/** Every quoted string in the web app, with the fixed parts of a template string joined together. */
function strings(): Found[] {
  const found: Found[] = [];
  for (const file of readdirSync(src).filter((f) => /\.tsx?$/.test(f))) {
    const source = ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      const classes = ts.isStringLiteralLike(node) ? node.text
        : ts.isTemplateExpression(node) ? [node.head, ...node.templateSpans.map((s) => s.literal)].map((p) => p.text).join(' ') : null;
      if (classes !== null) {
        const parent = node.parent;
        const name = ts.isPropertyAssignment(parent) && (ts.isStringLiteralLike(parent.name) || ts.isIdentifier(parent.name)) ? parent.name.text : '';
        found.push({ where: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, name, classes });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

// `hover:bg-bad-soft/50` is variant "hover:", colour "bad-soft", 50 per cent solid.
const BACKGROUND = /^((?:[\w-]+:)*)bg-((?:ok|warn|bad|ai|accent)(?:-soft)?)(?:\/(\d+))?$/;
const TEXT = /^((?:[\w-]+:)*)text-(fg|muted|ok|warn|bad|ai|accent|accent-fg)$/;

interface Pair { where: string; name: string; text: string | null; background: string; alpha: number }

/** The coloured backgrounds in the app. `text` is null for a dot or bar: a solid colour with no text of its own. */
function usedPairs(): Pair[] {
  return strings().flatMap(({ where, name, classes }) => {
    const words = classes.split(/\s+/);
    const texts = words.flatMap((w) => { const m = TEXT.exec(w); return m ? [{ variant: m[1], colour: m[2] }] : []; });
    return words.flatMap((word) => {
      const m = BACKGROUND.exec(word);
      if (!m) return [];
      const [, variant, background, percent] = m;
      const own = (texts.find((t) => t.variant === variant) ?? texts.find((t) => t.variant === ''))?.colour;
      const solid = !background.endsWith('-soft') && !percent;
      return [{ where, name, background, alpha: percent ? Number(percent) / 100 : 1, text: own ?? (solid ? null : 'fg') }];
    });
  });
}

/** A see-through colour as it looks on the surface under it. */
function over(top: string, under: string, alpha: number): string {
  return '#' + [1, 3, 5].map((i) => Math.round(parseInt(top.slice(i, i + 2), 16) * alpha + parseInt(under.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}

/** What is wrong with `fg` on `background` in either theme. A see-through background is tried on every surface. */
function failures(fg: string, background: string, least: number, alpha = 1): string[] {
  return themes.flatMap(({ theme, colours }) => (alpha < 1 ? surfaces : [null]).flatMap((surface) => {
    assert.ok(colours[fg] && colours[background], `${theme} theme lacks --${fg} or --${background}`);
    const behind = surface ? over(colours[background], colours[surface], alpha) : colours[background];
    const ratio = contrast(colours[fg], behind);
    return ratio >= least ? [] : [`${theme}: --${fg} on --${background}${surface ? ` over --${surface}` : ''} is ${ratio.toFixed(2)}:1, needs ${least}:1`];
  }));
}

const pairs = usedPairs();

test('contrast: the scan of the web app finds its colour pairs', () => {
  assert.ok(pairs.length >= 20, `only ${pairs.length} pairs found, so the scan is broken`);
});

test('contrast: text on every coloured background the app uses is at least 4.5:1', () => {
  const failing = pairs.flatMap(({ where, text, background, alpha }) =>
    text === null ? [] : failures(text, background, 4.5, alpha).map((f) => `${where} ${f}`));
  assert.deepEqual(failing, []);
});

test('contrast: grey text inside a soft coloured box is at least 4.5:1', () => {
  // A box and the grey text in it are often separate strings (a comment's date), which the scan cannot join.
  const soft = [...new Set(pairs.map((p) => p.background).filter((b) => b.endsWith('-soft')))];
  assert.deepEqual(soft.flatMap((b) => failures('muted', b, 4.5)), []);
});

test('contrast: solid dots and bars are at least 3:1 against the surface they sit on', () => {
  const failing = pairs.flatMap(({ where, name, text, background }) =>
    text !== null || FAINT_DOTS.has(name) ? [] : surfaces.flatMap((s) => failures(background, s, 3)).map((f) => `${where} ${f}`));
  assert.deepEqual(failing, []);
});

test('contrast: every status dot is at least 3:1, except the ones named as faint', () => {
  const names = new Set<string>();
  const failing = strings().filter((s) => s.where.startsWith('structure.tsx:') && s.name && /^bg-[\w-]+$/.test(s.classes)).flatMap(({ name, classes }) => {
    names.add(name);
    return FAINT_DOTS.has(name) ? [] : surfaces.flatMap((s) => failures(classes.slice(3), s, 3)).map((f) => `${name}: ${f}`);
  });
  for (const name of FAINT_DOTS) assert.ok(names.has(name), `no status dot is called "${name}" any more, so take it off the list`);
  assert.deepEqual(failing, []);
});
