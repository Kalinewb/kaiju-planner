// Deleting a comment and revoking a token cannot be undone: each asks first and says when it fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const src = join(import.meta.dirname, '..', 'web', 'src');
const parse = (file: string) => ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function all(root: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); };
  walk(root); return out;
}
function up(node: ts.Node, found: (n: ts.Node, child: ts.Node) => boolean): ts.Node | undefined {
  for (let child = node; child.parent; child = child.parent) if (found(child.parent, child)) return child.parent;
}

for (const [file, call] of [['comments.tsx', 'removeComment'], ['pages-misc.tsx', 'revokeToken']]) {
  const nodes = all(parse(file));
  const uses = nodes.filter((n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && n.name.text === call);
  const tried = () => up(uses[0], (p, child) => ts.isTryStatement(p) && p.tryBlock === child) as ts.TryStatement | undefined;

  test(`ask first: ${call} is inside a try block that shows the failure`, () => {
    assert.equal(uses.length, 1, `${file} should call api.${call} in one place`);
    const failed = tried()?.catchClause?.getText() ?? '';
    assert.match(failed, /setErr\(`Could not /);
    assert.match(failed, /x instanceof ApiError \? `\$\{x\.message\} `/);
    assert.match(failed, /try again/);
  });

  test(`ask first: ${call} only runs when a Confirm is answered yes`, () => {
    const fn = up(uses[0], (p) => ts.isFunctionDeclaration(p) || ts.isArrowFunction(p)) as ts.FunctionDeclaration;
    assert.ok(ts.isFunctionDeclaration(fn), `api.${call} should sit in a named function`);
    const refs = nodes.filter((n) => ts.isIdentifier(n) && n.text === fn.name!.text && n !== fn.name);
    assert.ok(refs.length > 0);
    for (const ref of refs) {
      const attr = up(ref, (p) => ts.isJsxAttribute(p)) as ts.JsxAttribute | undefined;
      assert.equal(attr?.name.getText(), 'onConfirm', `${fn.name!.text} is used outside onConfirm`);
      const el = attr!.parent.parent as ts.JsxSelfClosingElement;
      assert.equal(el.tagName.getText(), 'Confirm');
      assert.ok(el.attributes.properties.some((a) => a.getText() === 'danger'), 'the question should look dangerous');
    }
  });
}

test('ask first: answering a question never submits the form around it', () => {
  const confirm = /export function Confirm\([\s\S]*?\n}\n/.exec(readFileSync(join(src, 'ui.tsx'), 'utf8'))![0];
  const buttons = confirm.match(/<Button [^\n]*/g)!;
  assert.equal(buttons.length, 2);
  for (const b of buttons) assert.ok(b.includes('type="button"'), b);
  assert.match(readFileSync(join(src, 'comments.tsx'), 'utf8'), /<Button type="button" variant="ghost" aria-label="Delete comment"/);
});
