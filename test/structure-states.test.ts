import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('structure.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
/** The source of one top-level function, so that one view cannot pass on another's code. */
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

test('structure states: the page waits for its lists, shows a failure and comes before every view', () => {
  const body = fn('Structure').getText();
  const line = body.split('\n').find((l) => l.includes('<LoadState'));
  assert.ok(line, 'uses <LoadState');
  const [, waits, shows, retry] = line.match(/^\s*if \((.*)\) return <LoadState error=\{(.*?)\} onRetry=\{(.*)\} \/>;$/) ?? [];
  assert.ok(retry, 'returns the load state instead of the page');
  assert.equal(waits, '!d.loaded || !links.data');
  assert.equal(shows, 'd.error ?? links.error');
  assert.match(retry, /\bd\.reload\(\)/);
  assert.match(retry, /\blinks\.reload\(\)/);
  for (const view of ['<PageHeader', '<Empty>', '<TableView', '<MapView']) assert.ok(body.indexOf(line) < body.indexOf(view), `comes before ${view}`);
  // A hook after an early return would break the page the moment its data arrived.
  assert.doesNotMatch(body.slice(body.indexOf(line)), /^ {2}(const .*= )?use[A-Z]\w*\(/m);
});

test('structure states: Try again reloads every list, and a failed main list is reported', () => {
  const body = fn('useStructureData').getText();
  const lists = [...body.matchAll(/const (\w+) = useAsync\(/g)].map((m) => m[1]);
  assert.ok(lists.length >= 7);
  const reload = body.slice(body.indexOf('reload: () =>'));
  for (const n of lists) assert.match(reload, new RegExp(`\\b${n}\\.reload\\(\\)`), `Try again reloads ${n}`);
  // Every list the page waits for can also say why it failed.
  const waited = [...body.match(/loaded: !!\((.*?)\)/)![1].matchAll(/(\w+)\.data/g)].map((m) => m[1]);
  assert.ok(waited.length);
  for (const n of waited) assert.match(body, new RegExp(`error: [^{}]*\\b${n}\\.error\\b`), `shows why ${n} failed`);
});

test('structure states: each shortened map name has the full name, type and status on hover', () => {
  const nodes = all(fn('MapView'));
  const cut = nodes.filter((n): n is ts.JsxExpression => ts.isJsxExpression(n) && /\.slice\(.*'…'/.test(n.getText()) && !all(n).some(ts.isJsxElement));
  assert.ok(cut.length, 'the map shortens long names');
  for (const label of cut) {
    let box: ts.Node = label;
    while (box && !(ts.isJsxElement(box) && box.openingElement.tagName.getText() === 'g')) box = box.parent;
    assert.ok(box, 'the shortened name is inside a box');
    const title = (box as ts.JsxElement).children.find((c): c is ts.JsxElement => ts.isJsxElement(c) && c.openingElement.tagName.getText() === 'title');
    assert.ok(title, 'the box has its own <title>');
    // One string, because React cannot put several pieces inside an SVG <title>.
    assert.equal(title.children.length, 1);
    assert.equal(title.children[0].getText(), '{full}');
    const full = nodes.find((n): n is ts.VariableDeclaration => ts.isVariableDeclaration(n) && n.name.getText() === 'full');
    const value = full?.initializer?.getText() ?? '';
    for (const part of ['p.title', 'p.data.type', 'p.status']) assert.ok(value.includes(`\${${part}`), `the title says ${part}`);
    assert.doesNotMatch(value, /slice/);
  }
});
