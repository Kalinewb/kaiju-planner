// On a phone the Approve, No and Open controls on a draft's row on "Needs you" are finger sized (44 px) and
// Approve and No have a gap between them. The compact look (small padding, small text) is kept for a mouse only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const source = ts.createSourceFile('needs.tsx', readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'needs.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };
const tagOf = (n: ts.Node) => ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '';
const attrsOf = (n: ts.Node) => ts.isJsxElement(n) ? n.openingElement.attributes : (n as ts.JsxSelfClosingElement).attributes;
const attr = (n: ts.Node, name: string) => attrsOf(n).properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer?.getText() ?? '';
const classesOf = (n: ts.Node) => attr(n, 'className').replace(/["{}`]/g, '').split(/\s+/).filter(Boolean);
const elements = all(source).filter((n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n));

const approve = elements.find((n) => tagOf(n) === 'Button' && attr(n, 'id').includes('approve-${'))!;
const no = elements.find((n) => tagOf(n) === 'Button' && attr(n, 'id').includes('no-${'))!;
const open = elements.find((n) => tagOf(n) === 'Link' && /^\s*Open\s*$/.test(ts.isJsxElement(n) ? n.children.map((c) => c.getText()).join('') : ''))!;

test('needs you touch buttons: the Approve, No and Open controls are found', () => {
  assert.ok(approve && no && open);
});

for (const [name, node] of [['Approve', approve], ['No', no]] as const) {
  test(`needs you touch buttons: ${name} is 44 px tall on touch screens and compact only for a mouse`, () => {
    const c = classesOf(node);
    assert.ok(c.includes('pointer-coarse:min-h-11'), 'no 44 px height on touch');
    for (const compact of ['!px-2', '!py-1', 'text-xs']) {
      assert.ok(!c.includes(compact), `${compact} would also apply on a phone`);
      assert.ok(c.includes(`pointer-fine:${compact}`), `the mouse layout lost pointer-fine:${compact}`);
    }
  });
}

test('needs you touch buttons: Open is at least 44 px tall and wide on touch screens', () => {
  assert.ok(classesOf(open).includes('tap-link'), 'tap-link makes a link 44 px on touch (styles.css)');
  const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8');
  assert.match(css, /\.tap-link \{[^}]*min-width: 44px;[^}]*min-height: 44px/);
});

test('needs you touch buttons: Approve, No and Open sit in one group with a bigger gap on touch screens', () => {
  const group = approve.parent as ts.Node;
  assert.equal(tagOf(group), 'div');
  assert.ok(all(group).includes(no) && all(group).includes(open), 'No and Open must share the group with Approve');
  const c = classesOf(group);
  assert.ok(c.includes('flex') && c.includes('gap-2'), 'the mouse layout keeps its gap');
  assert.ok(c.includes('pointer-coarse:gap-3'), 'no wider gap on touch');
});
