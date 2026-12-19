// On a phone the menu that moves a task card on the Tasks board is finger sized (at least 44 px tall).
// The compact look (small padding, small text) is kept for a mouse only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const src = join(import.meta.dirname, '..', 'web', 'src');
const source = ts.createSourceFile('planning.tsx', readFileSync(join(src, 'planning.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };
const attrsOf = (n: ts.Node) => ts.isJsxElement(n) ? n.openingElement.attributes : (n as ts.JsxSelfClosingElement).attributes;
const tagOf = (n: ts.Node) => ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '';
const attr = (n: ts.Node, name: string) => attrsOf(n).properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer?.getText() ?? '';
const classes = (text: string) => text.replace(/["{}`]/g, '').split(/\s+/).filter(Boolean);

const menu = all(source).find((n) => (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && tagOf(n) === 'StatusControl' && attr(n, 'name').includes('Move ${'))!;

test('task card touch: the menu that moves a task card is found', () => {
  assert.ok(menu, 'no StatusControl named "Move <task>" on the Tasks board');
});

test('task card touch: the menu is 44 px tall on touch screens and compact only for a mouse', () => {
  const c = classes(attr(menu, 'selectClassName'));
  assert.ok(c.includes('pointer-coarse:min-h-11'), 'no 44 px height on touch');
  for (const compact of ['!py-0.5', 'text-xs']) {
    assert.ok(!c.includes(compact), `${compact} would also apply on a phone`);
    assert.ok(c.includes(`pointer-fine:${compact}`), `the mouse layout lost pointer-fine:${compact}`);
  }
});

test('task card touch: nothing else in the menu shrinks it on touch screens', () => {
  const status = readFileSync(join(src, 'status.tsx'), 'utf8');
  assert.doesNotMatch(status, /<select[^>]*(max-h-|h-\d|min-h-0)/, 'the picker must not set its own small height');
  const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.match(coarse, /button, select,[^{]*\{\s*min-height: 44px;/, 'styles.css gives every select 44 px on touch');
});
