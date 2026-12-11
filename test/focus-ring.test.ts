import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const src = join(import.meta.dirname, '..', 'web', 'src');
const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const SELECTOR = {
  summary: 'summary:focus-visible',
  button: '[role="button"]:focus-visible',
  other: '[tabindex="0"]:focus-visible',
};

interface Stop { kind: keyof typeof SELECTOR; where: string; style: string }

/** Every keyboard stop in the app that is not a native button, link or field. */
function stops(): Stop[] {
  const found: Stop[] = [];
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))) {
    const file = ts.createSourceFile(name, readFileSync(join(src, name), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText();
        const attr = (key: string) => node.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === key)?.getText() ?? '';
        const reachable = /\b0\b/.test(attr('tabIndex'));
        const kind = tag === 'summary' ? 'summary'
          : !reachable || tag === 'button' ? null
          : attr('role') === 'role="button"' ? 'button' : 'other';
        if (kind) found.push({ kind, where: `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, style: attr('style') });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

const rule = css.match(/([^{}]*button:focus-visible[^{}]*)\{([^}]*)\}/);

test('focus ring: the one rule is an accent outline', () => {
  assert.ok(rule, 'styles.css has the focus rule');
  assert.match(rule[2], /outline:\s*2px solid var\(--accent\)/);
  assert.match(rule[2], /outline-offset:\s*1px/);
});

test('focus ring: the rule names every kind of keyboard stop the app uses', () => {
  const selectors = rule![1].split(',').map((s) => s.trim());
  const used = stops();
  assert.deepEqual([...new Set(used.map((s) => s.kind))].sort(), ['button', 'other', 'summary'], 'the search finds each kind');
  for (const s of used) assert.ok(selectors.includes(SELECTOR[s.kind]), `${s.where} needs ${SELECTOR[s.kind]}`);
});

test('focus ring: no keyboard stop turns the outline off in its own style, which would hide the ring', () => {
  for (const s of stops()) assert.doesNotMatch(s.style, /outline:[^,]*(['"]none['"]|\b0\b)/, s.where);
});
