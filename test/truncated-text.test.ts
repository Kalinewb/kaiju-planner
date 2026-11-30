import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

// Names must be readable in full, on touch screens too, where there is no hover to show a tooltip.
const src = join(import.meta.dirname, '..', 'web', 'src');
const parse = (file: string, text = readFileSync(join(src, file), 'utf8')) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (n: ts.Node): n is Tag => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const attr = (tag: Tag, name: string) => tag.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
/** The expression in `title={…}`, as written. */
const titleOf = (tag: Tag) => { const v = attr(tag, 'title')?.initializer; return v && ts.isJsxExpression(v) ? v.expression?.getText() : undefined; };
/** The expressions an element shows as its own text. */
const shown = (tag: Tag) => (ts.isJsxElement(tag.parent) ? tag.parent.children : []).flatMap((c) => (ts.isJsxExpression(c) && c.expression ? [c.expression.getText()] : []));
/** The element a node is written in: the attribute's own tag, or the nearest element around it. */
function tagOf(n: ts.Node): Tag | undefined {
  for (let p: ts.Node | undefined = n; p; p = p.parent) {
    if (isTag(p)) return p;
    if (ts.isJsxElement(p)) return p.openingElement;
  }
}
/** The class names written on an element, including inside cx() and template strings. */
function classes(tag: Tag): string[] {
  const value = attr(tag, 'className');
  if (!value) return [];
  return all(value).flatMap((n) => (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text.split(/\s+/) : []));
}

/** Every place that cuts text off with an ellipsis but gives no way to read the rest. */
function cutOff(source: ts.SourceFile): string[] {
  return all(source).flatMap((n) => {
    const byClass = (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && /(^|[\s:!])(truncate|text-ellipsis)(!|\s|$)/.test(n.text);
    const byStyle = ts.isPropertyAssignment(n) && n.name.getText() === 'textOverflow' && n.initializer.getText().includes('ellipsis');
    if (!byClass && !byStyle) return [];
    const tag = tagOf(n);
    const title = tag && titleOf(tag);
    if (tag && title && shown(tag).includes(title)) return [];
    return [`${source.fileName}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`];
  });
}

test('cut-off text: the check catches an ellipsis with no full text, and accepts one with it', () => {
  const bad = (code: string) => cutOff(parse('x.tsx', code)).length;
  assert.equal(bad('<span className="min-w-0 truncate">{name}</span>'), 1);
  assert.equal(bad('<span className={cx("a", on && "sm:truncate")}>{name}</span>'), 1);
  assert.equal(bad('<span className="text-ellipsis">{name}</span>'), 1);
  assert.equal(bad('<button style={{ textOverflow: "ellipsis" }}>{name}</button>'), 1);
  assert.equal(bad('<span className="truncate" title={other}>{name}</span>'), 1);
  assert.equal(bad('const c = "truncate";'), 1);
  assert.equal(bad('<span className="truncate" title={name}>{name}</span>'), 0);
  assert.equal(bad('<button title={name} style={{ textOverflow: "ellipsis" }}>{name}</button>'), 0);
});

test('cut-off text: every shortened name in the app has its full text in a title', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  assert.ok(files.includes('App.tsx'));
  assert.deepEqual(files.flatMap((f) => cutOff(parse(f))), []);
});

// Where names wrap instead, `of` is the expression that shows the name.
const wrapping: [file: string, of: string][] = [
  ['looks.tsx', 's.title'],
  ['features.tsx', "f.title || 'Untitled'"],
  ['palette.tsx', "e.title || 'Untitled'"],
  ['planning.tsx', 't.title'],
  ['planning.tsx', 'f!.title'],
  ['planning.tsx', 'd.title'],
  ['planning.tsx', 'p.title'],
  ['designer.tsx', 'nameOf(e) !== ELEMENT_BY_TYPE[e.type].label ? `· ${nameOf(e)}` : \'\''],
  ['App.tsx', 'project.data.entity.title'],
  ['structure.tsx', 'n.part.title'],
  // The item's own page, where the full name must always be readable.
  ['ui.tsx', 'title'],
  ['structure.tsx', 'node.title'],
  ['structure.tsx', 'project.title'],
];
/** The elements around a tag, itself first. */
function around(tag: Tag): Tag[] {
  const out = [tag];
  for (let p: ts.Node | undefined = ts.isJsxOpeningElement(tag) ? tag.parent.parent : tag.parent; p; p = p.parent) if (ts.isJsxElement(p)) out.push(p.openingElement);
  return out;
}
/** Elements showing `of` as text, leaving out drop-down options, which the browser draws itself. */
const showing = (file: string, of: string) => all(parse(file)).filter(isTag).filter((t) => t.tagName.getText() !== 'option' && shown(t).includes(of));

for (const [file, of] of wrapping) {
  test(`cut-off text: ${file} wraps ${of} onto more lines`, () => {
    // Only the places that lay the name out as a list or page heading; the same words can appear in running text.
    const found = showing(file, of).filter((t) => around(t).some((a) => classes(a).some((c) => c === 'break-words' || c === 'wrap-anywhere')));
    assert.ok(found.length > 0, `${file} shows ${of} nowhere that wraps long names`);
    for (const t of found) for (const a of around(t)) for (const c of classes(a)) assert.doesNotMatch(c, /(^|:)(truncate|text-ellipsis|whitespace-nowrap)$/, `${file}: ${of}`);
  });
}

test('cut-off text: the sidebar shows the project name as typed, not in capitals', () => {
  const names = showing('App.tsx', 'project.data.entity.title');
  assert.equal(names.length, 1, 'the sidebar shows the project name once');
  for (const a of around(names[0])) {
    for (const c of classes(a)) assert.doesNotMatch(c, /(^|:)(uppercase|lowercase|capitalize)$/);
    assert.doesNotMatch(attr(a, 'style')?.getText() ?? '', /textTransform|fontVariant/);
  }
});
