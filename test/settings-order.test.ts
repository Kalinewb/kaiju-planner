// Settings shows Claude Code access first: connecting Claude Code is the first thing a new user does there.
// The test reads the Settings page's JSX tree, so any element placed above the card (a named card, a plain
// <Card>, a <div> or a {condition && …}) fails it, not only the cards known today.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const file = 'web/src/pages-misc.tsx';
const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findFunction(name: string): ts.FunctionDeclaration {
  for (const s of source.statements) if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s;
  throw new Error(`${name} not found in ${file}`);
}

// The children React draws: whitespace-only text and empty {/* comments */} are left out.
function drawn(children: ts.NodeArray<ts.JsxChild>): ts.JsxChild[] {
  return children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));
}

function tagName(c: ts.JsxChild): string {
  if (ts.isJsxSelfClosingElement(c)) return c.tagName.getText(source);
  if (ts.isJsxElement(c)) return c.openingElement.tagName.getText(source);
  return c.getText(source).slice(0, 40);
}

function returnedJsx(fn: ts.FunctionDeclaration): ts.JsxFragment | ts.JsxElement {
  let found: ts.JsxFragment | ts.JsxElement | undefined;
  for (const s of fn.body!.statements) {
    if (!ts.isReturnStatement(s) || !s.expression) continue;
    let e: ts.Expression = s.expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isJsxFragment(e) || ts.isJsxElement(e)) found = e;
  }
  assert.ok(found, 'SettingsPage returns JSX');
  return found;
}

test('Settings: nothing but the page title comes before the cards', () => {
  const top = drawn(returnedJsx(findFunction('SettingsPage')).children);
  assert.deepEqual(top.map(tagName), ['PageHeader', 'div'], 'the page is its title, then the grid of cards');
});

test('Settings: Claude Code access is the first card, above every other one', () => {
  const top = drawn(returnedJsx(findFunction('SettingsPage')).children);
  const grid = top[1];
  assert.ok(ts.isJsxElement(grid), 'the cards sit in one grid');
  const cards = drawn(grid.children);
  assert.ok(cards.length > 1, 'the grid holds the Settings cards');
  assert.equal(tagName(cards[0]), 'TokenSettings', `the first card is Claude Code access, not ${tagName(cards[0])}`);
  assert.equal(cards.filter((c) => tagName(c) === 'TokenSettings').length, 1, 'Claude Code access is shown once');
});

test('Settings: the first card keeps its heading "Claude Code access", as the README says', () => {
  const card = findFunction('TokenSettings').getText(source);
  assert.match(card, /<h2[^>]*>Claude Code access\b/);
  assert.match(card, /lg:col-span-2/, 'the card spans the full width');
});
