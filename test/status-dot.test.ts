// A component's status is said in words, not only with a coloured dot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('structure.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function fn(name: string) {
  const found = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found, `${name} is in structure.tsx`);
  return found;
}
function all(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [node];
  node.forEachChild((c) => { out.push(...all(c)); });
  return out;
}
/** The opening tags of one name inside a function, each with its attributes as written. */
function tags(of: string, name: string) {
  return all(fn(of)).filter((n): n is ts.JsxOpeningElement | ts.JsxSelfClosingElement => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === name)
    .map((n) => Object.fromEntries(n.attributes.properties.filter(ts.isJsxAttribute).map((a) => [a.name.getText(), a.initializer?.getText() ?? ''])));
}

test('status dot: a screen reader reads the dot as the status', () => {
  const [dot] = tags('Dot', 'span');
  assert.equal(dot.role, '"img"');
  assert.equal(dot['aria-label'], '{status}');
});

test('status dot: a tree row writes the status in words, on phones too, and does not say it twice', () => {
  const badges = tags('Row', 'StatusBadge');
  assert.deepEqual(badges, [{ status: '{p.status}' }]);
  // Nothing around the words hides them at any width.
  let box: ts.Node = all(fn('Row')).find((n) => ts.isJsxSelfClosingElement(n) && n.tagName.getText() === 'StatusBadge')!;
  while (box.parent) { box = box.parent; if (ts.isJsxElement(box)) assert.doesNotMatch(box.openingElement.getText(), /\b(hidden|sr-only)\b/); }
  assert.match(fn('Row').getText(), /<span aria-hidden="true"[^>]*><Dot status=\{p\.status\} \/><\/span>/);
});

test('status dot: a sidebar link has the status in its title', () => {
  const [link] = tags('SidebarTree', 'NavLink');
  assert.equal(link.title, "{`${n.part.data.type || 'Component'}: ${n.part.title}, ${n.part.status}`}");
});
