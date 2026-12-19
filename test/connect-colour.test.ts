// The Claude Code connection panel: a successful "Connected" must not sit on the amber warning colour,
// while the "shown only once" warning and the plain-http warning keep it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const file = new URL('../web/src/connect-claude.tsx', import.meta.url);
const sf = ts.createSourceFile('connect-claude.tsx', readFileSync(file, 'utf8'), ts.ScriptTarget.ES2023, true, ts.ScriptKind.TSX);

/** The class names of a JSX element, when written as a plain string. */
function classes(node: ts.Node): string {
  const attrs = ts.isJsxElement(node) ? node.openingElement.attributes : ts.isJsxSelfClosingElement(node) ? node.attributes : undefined;
  const a = attrs?.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className');
  return a?.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : '';
}

/** The class names of the element holding `text` directly (a <strong> counts as its parent's text) and of everything around it. */
function find(text: string): { own: string; above: string[] } {
  let hit: { own: string; above: string[] } | undefined;
  (function walk(n: ts.Node, above: string[]) {
    const holds = (e: ts.JsxElement) => e.children.some((c) => ts.isJsxText(c) && c.text.includes(text));
    if (!hit && ts.isJsxElement(n) && holds(n)) {
      const strong = n.openingElement.tagName.getText() === 'strong';
      hit = strong ? { own: above[above.length - 1] ?? '', above: above.slice(0, -1) } : { own: classes(n), above };
    }
    const next = ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) ? [...above, classes(n)] : above;
    ts.forEachChild(n, (c) => walk(c, next));
  })(sf, []);
  assert.ok(hit, `could not find "${text}" in connect-claude.tsx`);
  return hit;
}

const amber = (c: string) => /\bbg-warn(-soft)?\b/.test(c);

test('the Connected line is not inside an amber container', () => {
  const { own, above } = find('Connected.');
  assert.ok(![own, ...above].some(amber), `Connected sits on amber: ${[...above, own].join(' | ')}`);
});

test('the Connected line keeps the ok colour', () => {
  const src = readFileSync(file, 'utf8');
  assert.match(src, /<p className="text-ok"><strong>✓ Connected\./);
});

test('the whole panel has a neutral surface, not amber', () => {
  const src = readFileSync(file, 'utf8');
  const panel = src.split('\n').find((l) => l.includes('aria-labelledby="connect-new-token"'));
  assert.ok(panel && !amber(panel) && /\bbg-(sunken|panel|bg)\b/.test(panel), 'panel root should use a neutral surface');
});

test('the shown-once warning is still on amber', () => {
  const { own, above } = find('Copy this now. It is shown only once');
  assert.ok([own, ...above].some((c) => /\bbg-warn-soft\b/.test(c)), 'shown-once warning lost its amber surface');
  assert.ok([own, ...above].some((c) => /\btext-warn\b/.test(c)));
});

test('the plain-http warning is still on amber', () => {
  const { own, above } = find('This page uses plain http');
  assert.ok([own, ...above].some((c) => /\bbg-warn-soft\b/.test(c)));
});
