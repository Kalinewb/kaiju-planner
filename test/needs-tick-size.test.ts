// On touch screens the labels around the tick boxes on Needs you (one per draft, one per type) are at least
// 44 by 44 px. The box and the mouse layout stay as they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const source = ts.createSourceFile('needs.tsx', readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'needs.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };
const labels = all(source).filter((n): n is ts.JsxElement => ts.isJsxElement(n) && n.openingElement.tagName.getText() === 'label');
const hasCheckbox = (l: ts.JsxElement) => all(l).some((n) => (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText() === 'input' && /type="checkbox"/.test(n.attributes.getText()));
const classesOf = (l: ts.JsxElement) => (l.openingElement.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === 'className')?.initializer?.getText() ?? '').replace(/["{}`]/g, '').split(/\s+/);
const ticks = labels.filter(hasCheckbox);

test('needs tick size: there is one label for a whole type and one for a draft', () => {
  assert.equal(ticks.length, 2);
});

for (const [i, name] of ['whole type', 'draft'].entries()) {
  test(`needs tick size: the ${name} label is at least 44 by 44 px on touch screens only`, () => {
    const c = classesOf(ticks[i]);
    assert.ok(c.includes('pointer-coarse:min-w-11'), 'no 44 px width on touch');
    assert.ok(c.includes('pointer-coarse:min-h-11'), 'no 44 px height on touch');
    assert.ok(!c.some((x) => /^(min-w-11|min-h-11)$/.test(x)), 'the minimum must not apply to a mouse');
  });
}
