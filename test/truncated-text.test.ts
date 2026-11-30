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

// Where names wrap instead: the element that shows the name, and the expression it shows.
const wrapping: [file: string, tag: string, of: string][] = [
  ['looks.tsx', 'div', 's.title'],
  ['features.tsx', 'div', "f.title || 'Untitled'"],
  ['palette.tsx', 'span', "e.title || 'Untitled'"],
  ['palette.tsx', 'span', "e.kind !== 'project' && names[e.project_id ?? ''] ? ` · ${names[e.project_id ?? '']}` : ''"],
  ['planning.tsx', 'span', 't.title'],
  ['planning.tsx', 'Link', 'f!.title'],
  ['planning.tsx', 'Link', 'd.title'],
  ['planning.tsx', 'h2', 'p.title'],
  ['designer.tsx', 'span', 'nameOf(e) !== ELEMENT_BY_TYPE[e.type].label ? `· ${nameOf(e)}` : \'\''],
  ['App.tsx', 'div', 'project.data.entity.title'],
  ['structure.tsx', 'span', 'n.part.title'],
  // The item's own page, where the full name must always be readable: page, panel and question headings.
  ['ui.tsx', 'h1', 'title'],
  ['ui.tsx', 'h2', 'title'],
  ['structure.tsx', 'h1', 'node.title'],
  ['structure.tsx', 'Link', 'project.title'],
];
/** The elements around a tag, itself first. */
function around(tag: Tag): Tag[] {
  const out = [tag];
  for (let p: ts.Node | undefined = ts.isJsxOpeningElement(tag) ? tag.parent.parent : tag.parent; p; p = p.parent) if (ts.isJsxElement(p)) out.push(p.openingElement);
  return out;
}
/** Elements showing `of` as text. */
const showing = (file: string, of: string) => all(parse(file)).filter(isTag).filter((t) => shown(t).includes(of));
const wraps = (t: Tag) => around(t).some((a) => classes(a).some((c) => c === 'break-words' || c === 'wrap-anywhere'));

for (const [file, tag, of] of wrapping) {
  test(`cut-off text: ${file} <${tag}> wraps ${of} onto more lines`, () => {
    const found = showing(file, of).filter((t) => t.tagName.getText() === tag);
    assert.ok(found.length > 0, `${file} has no <${tag}> showing ${of}`);
    // Every one of them, so that one which still wraps cannot hide another that stopped.
    for (const t of found) {
      assert.ok(wraps(t), `${file}: <${tag}> showing ${of} does not wrap long names`);
      for (const a of around(t)) for (const c of classes(a)) assert.doesNotMatch(c, /(^|:)(truncate|text-ellipsis|whitespace-nowrap)$/, `${file}: ${of}`);
    }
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

test('cut-off text: a Looks card keeps its picture area as wide as the card', () => {
  const [card] = showing('looks.tsx', 's.title').map((t) => around(t).find((a) => a.tagName.getText() === 'button'));
  assert.ok(card, 'the name sits in a card button');
  // Browsers do not stretch what is inside a button laid out as a flex column unless told to.
  assert.ok(!classes(card).includes('flex-col') || classes(card).includes('items-stretch'));
});
