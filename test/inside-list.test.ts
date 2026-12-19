import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// The "Inside" card of a component's Overview, read from its source as test/structure-states.test.ts reads the page.
const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('structure.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const overview = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'NodeOverview');
assert.ok(overview, 'NodeOverview is in structure.tsx');

function all(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [node];
  node.forEachChild((c) => { out.push(...all(c)); });
  return out;
}
const tagName = (n: ts.Node) => (ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '');
const attrs = (n: ts.Node) => (ts.isJsxElement(n) ? n.openingElement : n as ts.JsxSelfClosingElement).attributes;
/** The class names an element carries, when className is a plain string. */
function classes(n: ts.Node): string[] {
  const a = ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) ? attrs(n).properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className') : undefined;
  return a?.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text.split(/\s+/) : [];
}
const elements = (root: ts.Node) => all(root).filter((n): n is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n));

const body = overview.body!;
const card = elements(body).find((n) => tagName(n) === 'Card' && elements(n).some((e) => tagName(e) === 'h2' && e.getText().includes('Inside {node.title}')));
assert.ok(card, 'the Inside card is drawn');
const row = elements(card).find((n) => tagName(n) === 'li');
assert.ok(row, 'the card draws one row per part inside');

test('inside list: the row stays on one line, and the counts text is never split', () => {
  const rowClasses = classes(row);
  assert.ok(rowClasses.includes('flex') && rowClasses.includes('items-center'), 'the row is one flex line');
  assert.ok(!rowClasses.includes('flex-wrap'), 'the row itself does not wrap its actions under the name');
  const counts = elements(row).find((n) => tagName(n) === 'span' && n.getText().includes('componentCounts('));
  assert.ok(counts, 'the row shows the counts text');
  assert.ok(classes(counts).includes('whitespace-nowrap'), 'the counts text is not wrapped');
});

/** The elements directly inside the row. */
const rowChildren = () => (row as ts.JsxElement).children.filter((c): c is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c));
const holds = (n: ts.Node, what: string) => elements(n).some((e) => tagName(e) === what || (what === 'counts' && e.getText().includes('componentCounts(')));

test('inside list: name and counts take the free width', () => {
  const free = rowChildren().filter((n) => classes(n).includes('flex-1'));
  assert.equal(free.length, 1, 'one group takes the free width');
  assert.ok(classes(free[0]).includes('min-w-0'), 'the group may shrink');
  assert.ok(holds(free[0], 'Link'), 'the name is in it');
  assert.ok(holds(free[0], 'counts'), 'the counts are in it');
  assert.ok(!holds(free[0], 'FeatureBar') && !holds(free[0], 'RemoveChild'), 'the actions are not in it');
});

test('inside list: the progress bar and Delete sit in one group on the right', () => {
  const groups = rowChildren().filter((n) => holds(n, 'FeatureBar') || holds(n, 'RemoveChild'));
  assert.equal(groups.length, 1, 'the bar and Delete share one element, directly in the row');
  const group = groups[0];
  assert.ok(holds(group, 'FeatureBar') && holds(group, 'RemoveChild'), 'both are in it');
  assert.ok(classes(group).includes('shrink-0'), 'the group keeps its size');
  assert.ok(classes(group).includes('flex') && classes(group).includes('items-center'), 'the group lines them up');
  const kids = rowChildren();
  assert.equal(kids[kids.length - 1], group, 'it comes last, after the name group, so it ends at the right edge');
});

test('inside list: "Nothing inside yet." has room above the + buttons', () => {
  const empty = elements(card).find((n) => tagName(n) === 'p' && n.getText().includes('Nothing inside yet.'));
  assert.ok(empty, 'the empty message is drawn');
  assert.ok(classes(empty).some((c) => /^mb-\d/.test(c)), 'it has bottom spacing');
  const list = elements(card).find((n) => tagName(n) === 'ul');
  assert.ok(list && classes(list).some((c) => /^mb-\d/.test(c)), 'the list has the same bottom spacing');
});
