import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('structure.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function all(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [node];
  node.forEachChild((c) => { out.push(...all(c)); });
  return out;
}
const tableView = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'TableView');
assert.ok(tableView, 'TableView is in structure.tsx');
const elements = all(tableView).filter((n): n is ts.JsxElement => ts.isJsxElement(n));
const tag = (e: ts.JsxElement) => e.openingElement.tagName.getText();
function classes(e: ts.JsxElement) {
  const attr = e.openingElement.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === 'className');
  const init = attr?.initializer;
  return init && ts.isStringLiteral(init) ? init.text.split(/\s+/) : [];
}
/** The column headings after "Component": the labels of the `columns` list the table and the phone list share. */
const columnsDecl = all(source).find((n): n is ts.VariableDeclaration => ts.isVariableDeclaration(n) && n.name.getText() === 'columns');
assert.ok(columnsDecl?.initializer && ts.isArrayLiteralExpression(columnsDecl.initializer), 'columns list is in structure.tsx');
const labels = columnsDecl.initializer.elements.map((e) => {
  assert.ok(ts.isArrayLiteralExpression(e) && ts.isStringLiteral(e.elements[0]!), 'each column starts with its label');
  return (e.elements[0] as ts.StringLiteral).text;
});
const mapsRows = (e: ts.JsxElement) => all(e).some((n) => ts.isCallExpression(n) && n.getText().startsWith('rows.map('));

test('structure phone: the table has a stacked list for phones that maps the same rows', () => {
  const list = elements.find((e) => tag(e) === 'ul' && classes(e).includes('sm:hidden'));
  assert.ok(list, 'a ul with sm:hidden');
  assert.ok(mapsRows(list), 'the list maps rows');
  assert.ok(elements.some((e) => tag(e) === 'li' && list.getText().includes(e.getText())), 'one li per row');
  assert.match(list.getText(), /<NameCell row=\{r\} base=\{base\} \/>/, 'the name is a link with its path');
});

test('structure phone: the table sits inside hidden sm:block and scrolls there', () => {
  const table = elements.find((e) => tag(e) === 'table');
  assert.ok(table, 'a table');
  const wrap = elements.find((e) => tag(e) === 'div' && e.getText().includes(table.getText()) && classes(e).includes('hidden'));
  assert.ok(wrap, 'the table is inside an element with hidden');
  for (const c of ['sm:block', 'overflow-x-auto']) assert.ok(classes(wrap).includes(c), `that element has ${c}`);
  assert.ok(mapsRows(wrap), 'the table maps the same rows');
});

test('structure phone: every column heading except Component is a <dt> label in the phone list', () => {
  assert.deepEqual(labels, ['Type', 'Status', 'Version', 'Install state', 'Info checked', 'Features', 'Open tasks', 'Drafts', 'Progress']);
  const list = elements.find((e) => tag(e) === 'ul' && classes(e).includes('sm:hidden'))!;
  const dls = all(list).filter((n): n is ts.JsxElement => ts.isJsxElement(n) && tag(n) === 'dl');
  assert.equal(dls.length, 1);
  assert.match(dls[0]!.getText(), /columns\.map\(\(\[label, cell\]\)/, 'the dl lists the shared columns');
  assert.ok(all(dls[0]!).some((n) => ts.isJsxElement(n) && tag(n) === 'dt' && n.children.some((c) => ts.isJsxExpression(c) && c.expression?.getText() === 'label')), 'each label is a dt');
  const th = elements.find((e) => tag(e) === 'thead')!.getText();
  assert.match(th, /\['Component', \.\.\.columns\.map\(\(\[label\]\) => label\)\]/, 'the table headings come from the same list');
});

test('structure phone: "No components match." appears once, for both layouts', () => {
  assert.equal(text.split('No components match.').length, 2);
  const empty = elements.find((e) => tag(e) === 'p' && e.getText().includes('No components match.'));
  assert.ok(empty);
  const parents = [] as ts.Node[]; for (let n: ts.Node | undefined = empty.parent; n; n = n.parent) parents.push(n);
  assert.ok(!parents.some((n) => ts.isJsxElement(n) && ['ul', 'table'].includes(tag(n))), 'outside both layouts');
});
