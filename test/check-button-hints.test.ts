// The arrow and remove buttons show only a symbol. With a mouse, hover text must say what each does, in the same words
// a screen reader says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const uiFile: string = '../web/src/ui.tsx';
const { withHint } = await import(uiFile);

/** The buttons in a file whose spoken name matches, and whether each is given its hover text from that name. */
function buttons(file: string, name: RegExp) {
  const source = ts.createSourceFile(file, readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { name: string; hinted: boolean; ownTitle: boolean }[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText() === 'button') {
      const attr = (key: string) => n.openingElement.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === key)?.initializer?.getText();
      const label = attr('aria-label') ?? '';
      if (name.test(label)) found.push({ name: label, hinted: ts.isCallExpression(n.parent) && n.parent.expression.getText() === 'withHint', ownTitle: attr('title') !== undefined });
    }
    ts.forEachChild(n, walk);
  };
  walk(source);
  return found;
}

test('the hover text is the spoken name', () => {
  for (const name of ['Move up', 'Move Wi-Fi & "VPN" down']) {
    const html = renderToStaticMarkup(withHint(createElement('button', { 'aria-label': name }, '↑')));
    const value = (key: string) => new RegExp(` ${key}="([^"]*)"`).exec(html)?.[1];
    assert.ok(value('title'));
    assert.equal(value('title'), value('aria-label'));
  }
});

test('test checklist: the move and remove buttons on a check have hover text', () => {
  const found = buttons('qa.tsx', /^"(Move up|Move down|Remove check)"$/);
  assert.deepEqual(found.map((b) => b.name), ['"Move up"', '"Move down"', '"Remove check"']);
  for (const b of found) assert.ok(b.hinted && !b.ownTitle, b.name);
});

test('UI builder outline: the move arrows have hover text', () => {
  const found = buttons('designer.tsx', /Move \$\{nameOf\(e\)\} (up|down)/);
  assert.equal(found.length, 2);
  for (const b of found) assert.ok(b.hinted && !b.ownTitle, b.name);
});
