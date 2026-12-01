// A button inside a link is two Tab stops for one action, is invalid HTML and is read out as "link, button".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const ui: string = '../web/src/ui.tsx';
const { Button, LinkButton, buttonClass } = await import(ui);

const LINKS = ['Link', 'NavLink', 'LinkButton', 'a'];
const BUTTONS = ['Button', 'button'];

/** The line numbers of buttons written anywhere inside a link. */
function nested(file: string, code: string): number[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: number[] = [];
  const walk = (node: ts.Node, inLink: boolean) => {
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    const name = tag?.tagName.getText(source) ?? '';
    if (inLink && BUTTONS.includes(name)) found.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    // Only what is between the tags is inside the link.
    ts.forEachChild(node, (child) => walk(child, inLink || (LINKS.includes(name) && child !== tag)));
  };
  walk(source, false);
  return found;
}

test('one focus stop: the check finds a button inside a link, however it is written', () => {
  for (const code of [
    '<Link to="/x"><Button>Go</Button></Link>',
    '<a href="/x">\n  <Button>Go</Button>\n</a>',
    '<NavLink to="/x"><span>{ok && <button>Go</button>}</span></NavLink>',
    '<LinkButton to="/x"><Button /></LinkButton>',
  ]) assert.equal(nested('x.tsx', `const x = ${code};`).length, 1, code);
  assert.deepEqual(nested('x.tsx', 'const x = <><Link to="/x">Go</Link><Button>Save</Button></>;'), []);
});

test('one focus stop: no file in the web app puts a button inside a link', () => {
  const src = join(import.meta.dirname, '..', 'web', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'));
  assert.ok(files.length > 0);
  assert.deepEqual(files.flatMap((f) => nested(f, readFileSync(join(src, f), 'utf8')).map((line) => `${f}:${line}`)), [],
    'use <LinkButton to="…"> from ui.tsx instead');
});

const html = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, element));
const classes = (markup: string) => /class="([^"]*)"/.exec(markup)![1].split(' ');

for (const variant of [undefined, 'default', 'primary', 'danger', 'ghost']) {
  test(`one focus stop: a link styled as a ${variant ?? 'plain'} button looks like that button`, () => {
    const button = classes(html(createElement(Button, { variant }, 'Go')));
    const link = html(createElement(LinkButton, { to: '/projects/new', variant }, 'Go'));
    assert.deepEqual(button, buttonClass(variant).split(' '));
    // The one addition: finger sized on touch screens, which styles.css gives buttons but not links.
    assert.deepEqual(classes(link), [...button, 'pointer-coarse:min-h-11']);
    assert.match(link, /^<a [^>]*href="\/projects\/new"[^>]*>Go<\/a>$/);
  });
}

test('one focus stop: extra classes are kept on a link styled as a button', () => {
  assert.ok(classes(html(createElement(LinkButton, { to: '/', className: 'shrink-0' }, 'Go'))).includes('shrink-0'));
});
