// A button that cannot be pressed yet must stay readable (4.5:1) in light, dark and device dark, and still look switched off.
// The colours are read from web/src/ui.tsx (the classes of every Button variant) and web/src/styles.css, not copied here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';
import { contrast } from './colour-contrast.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const ui: string = '../web/src/ui.tsx';
const { buttonClass } = await import(ui) as { buttonClass: (variant?: string) => string };

const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The colour variables of the one rule that starts with `selector {`, after `from` (as in test/contrast.test.ts). */
function variables(selector: string, from = 0): Record<string, string> {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(from >= 0 && start >= 0, `styles.css has no "${selector}" rule`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const themes = [
  { theme: 'light', colours: variables(':root') },
  { theme: 'dark', colours: variables(':root[data-theme="dark"]') },
  { theme: 'device dark', colours: variables(':root:not([data-theme="light"])', css.indexOf('@media (prefers-color-scheme: dark)')) },
];
const variants = [undefined, 'default', 'primary', 'danger', 'ghost'];
const name = (v?: string) => v ?? 'plain';

type Colours = Record<string, string>;
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `top` laid over `under` at the given opacity, as the browser draws a half see-through button. */
function blend(top: string, under: string, opacity: number): string {
  const [a, b] = [rgb(top), rgb(under)];
  return '#' + a.map((c, i) => Math.round(c * opacity + b[i] * (1 - opacity)).toString(16).padStart(2, '0')).join('');
}
function resolve(value: string, colours: Colours): string {
  const m = /^var\(--([\w-]+)\)$/.exec(value.trim());
  assert.ok(m, `"${value}" is not a theme colour variable`);
  assert.ok(colours[m[1]], `the theme lacks --${m[1]}`);
  return colours[m[1]];
}

/** The declarations of the unlayered styles.css rule that applies to a disabled button with these classes, if any. */
function disabledRule(classes: string[]): Record<string, string> {
  const decls: Record<string, string> = {};
  for (const [, selector, body] of css.matchAll(/(button[^{},]*:disabled)\s*\{([^}]*)\}/g)) {
    const required = [...selector.matchAll(/\.((?:\\.|[\w-])+)/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
    if (!required.every((c) => classes.includes(c))) continue;
    for (const d of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) decls[d[1]] = d[2].trim();
  }
  return decls;
}

/** What the label and the button are painted with, once a button of this variant is switched off, over a given surface. */
function disabledLook(variant: string | undefined, colours: Colours, surface: string) {
  const classes = buttonClass(variant).split(' ');
  const word = (re: RegExp) => classes.map((c) => re.exec(c)?.[1]).find(Boolean);
  const textVar = word(/^text-(accent-fg|bad|muted|fg)$/) ?? 'fg';
  const bgVar = word(/^bg-(accent|panel)$/);
  const utility = classes.find((c) => /^disabled:opacity-\d+$/.test(c));
  const rule = disabledRule(classes);
  const opacity = rule.opacity !== undefined ? Number(rule.opacity) : utility ? Number(utility.split('-').pop()) / 100 : 1;
  const text = rule.color ? resolve(rule.color, colours) : colours[textVar];
  const bgValue = rule['background-color'] ?? rule.background;
  const background = bgValue ? resolve(bgValue, colours) : bgVar ? colours[bgVar] : surface;
  // Under 100% opacity the label and its background fade towards whatever is behind the button.
  return { classes, rule, opacity, text: blend(text, surface, opacity), background: blend(background, surface, opacity) };
}

test('disabled buttons: the contrast formula gives the WCAG ratio', () => {
  assert.equal(contrast('#000000', '#ffffff').toFixed(2), '21.00');
});

test('disabled buttons: the three themes were read', () => {
  assert.deepEqual(themes.map((t) => t.theme), ['light', 'dark', 'device dark']);
  assert.deepEqual(themes[2].colours, themes[1].colours);
});

for (const { theme, colours } of themes) {
  for (const variant of variants) {
    for (const surface of ['bg', 'panel', 'sunken']) {
      test(`disabled buttons: a ${name(variant)} button's label is at least 4.5:1 in ${theme} on --${surface}`, () => {
        const look = disabledLook(variant, colours, colours[surface]);
        const ratio = contrast(look.text, look.background);
        assert.ok(ratio >= 4.5, `${look.text} on ${look.background} (opacity ${look.opacity}) is ${ratio.toFixed(2)}:1`);
      });
    }
  }
}

for (const variant of variants) {
  test(`disabled buttons: a ${name(variant)} button is not faded with opacity, which fades the label too`, () => {
    for (const { theme, colours } of themes) assert.equal(disabledLook(variant, colours, colours.panel).opacity, 1, theme);
  });

  test(`disabled buttons: a ${name(variant)} button still looks switched off, in every theme`, () => {
    for (const { theme, colours } of themes) {
      const off = disabledLook(variant, colours, colours.panel);
      // Colour alone is not enough: it has a dashed outline and the not-allowed cursor, and no hover colour of its own.
      assert.match(off.rule.outline ?? '', /dashed/, `${theme}: no dashed outline`);
      assert.ok(off.classes.includes('disabled:cursor-not-allowed'), 'no not-allowed cursor');
      // It has to differ from the same button switched on.
      const enabledClasses = off.classes.filter((c) => !c.startsWith('disabled:'));
      const enabledBg = /\bbg-(accent|panel)\b/.exec(enabledClasses.join(' '))?.[1];
      assert.notEqual(off.background, enabledBg ? colours[enabledBg] : colours.panel, `${theme}: same background as the enabled button`);
    }
  });
}

test('disabled buttons: the rule cannot drift away from the class every Button gets', () => {
  for (const variant of variants) assert.ok(Object.keys(disabledRule(buttonClass(variant).split(' '))).length > 0, `${name(variant)}: no styles.css rule matches a disabled button`);
  assert.ok(!/button\.disabled\\:opacity-50:disabled[^{]*\{[^}]*!important/.test(css), 'the rule does not need !important: unlayered CSS already beats Tailwind');
});
