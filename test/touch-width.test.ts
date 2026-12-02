// On touch screens narrow icon buttons and links that stand on their own must be at least 44px wide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const src = join(import.meta.dirname, '..', 'web', 'src');
const parse = (file: string) => ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (n: ts.Node): n is Tag => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const tags = (file: string, ...names: string[]) => all(parse(file)).filter(isTag).filter((t) => names.includes(t.tagName.getText()));
const attr = (tag: Tag, name: string) => tag.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer?.getText();
/** The class names written on an element, including inside cx() and template strings. */
function classes(tag: Tag): string[] {
  const value = tag.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === 'className');
  if (!value) return [];
  return all(value).flatMap((n) => (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text.split(/\s+/) : []));
}
/** Everything written between an element's opening and closing tags, with line breaks closed up. */
const inside = (tag: Tag) => (ts.isJsxElement(tag.parent) ? tag.parent.children.map((c) => c.getFullText()).join('').trim() : '');
/** The nearest element around a tag. */
function parentOf(tag: Tag): Tag | undefined {
  for (let p: ts.Node | undefined = ts.isJsxOpeningElement(tag) ? tag.parent.parent : tag.parent; p; p = p.parent) if (ts.isJsxElement(p)) return p.openingElement;
}

const narrow: [file: string, what: string, count: number, match: (t: Tag) => boolean][] = [
  ['qa.tsx', 'result', 1, (t) => attr(t, 'role') === '"radio"'],
  ['qa.tsx', 'note', 1, (t) => attr(t, 'aria-label') === '"Note"'],
  ['qa.tsx', 'move', 2, (t) => /^"Move (up|down)"$/.test(attr(t, 'aria-label') ?? '')],
  ['qa.tsx', 'remove', 1, (t) => attr(t, 'aria-label') === '"Remove check"'],
  ['structure.tsx', 'tree expand', 2, (t) => (attr(t, 'aria-label') ?? '').includes('Expand ')],
  ['designer.tsx', 'outline arrow', 2, (t) => /Move \$\{nameOf\(e\)\} (up|down)/.test(attr(t, 'aria-label') ?? '')],
  ['toast.tsx', 'dismiss', 1, (t) => attr(t, 'aria-label') === '"Dismiss"'],
];
for (const [file, what, count, match] of narrow) {
  test(`touch width: ${file} ${what} buttons are at least 44px wide on touch screens only`, () => {
    const found = tags(file, 'button').filter(match);
    assert.equal(found.length, count);
    for (const t of found) {
      assert.ok(classes(t).includes('pointer-coarse:min-w-11'), t.getText().slice(0, 140));
      assert.ok(!classes(t).includes('min-w-11'), 'the mouse layout keeps its size');
    }
  });
}

test('touch width: a QA check wraps, and its small buttons wrap together on touch screens', () => {
  const buttons = tags('qa.tsx', 'button').filter((t) => /^"(Note|Move up|Move down|Remove check)"$/.test(attr(t, 'aria-label') ?? ''));
  const groups = new Set(buttons.map(parentOf));
  assert.equal(groups.size, 1, 'note, move and remove share one group');
  const [group] = [...groups];
  // `contents` keeps the group out of the mouse layout.
  for (const c of ['contents', 'pointer-coarse:flex', 'pointer-coarse:ml-auto']) assert.ok(classes(group!).includes(c), `missing ${c}`);
  assert.ok(classes(parentOf(group!)!).includes('flex-wrap'), 'the row wraps');
});

const css = readFileSync(join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('touch width: .tap-link is a 44px tap area, on touch screens only', () => {
  const coarse = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  const rule = /\.tap-link\s*\{([^}]*)\}/.exec(coarse)?.[1] ?? '';
  for (const d of ['display: inline-block', 'align-content: center', 'min-width: 44px', 'min-height: 44px']) assert.ok(rule.includes(`${d};`), `missing ${d}`);
  assert.equal(css.split('.tap-link').length, 2, 'no .tap-link rule outside the touch block');
});

test('touch width: a long name in a .tap-link wraps without squeezing table columns', () => {
  const rule = /\.tap-link\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  // `anywhere` would let an auto-layout table column shrink until names break in the middle of a word.
  assert.ok(rule.includes('overflow-wrap: break-word;'));
  assert.doesNotMatch(rule, /anywhere/);
  // break-word only wraps a very long word when the link cannot grow past its container.
  assert.ok(rule.includes('max-width: 100%;'));
  assert.ok(!rule.includes('flex'), 'text inside a flex box would not shrink to wrap');
  // A breadcrumb link sits in a flex item, which must be allowed to shrink for the name to wrap.
  const [crumb] = tags('structure.tsx', 'Link').filter((t) => inside(t) === '{p.title}').map(parentOf).filter((t) => t?.tagName.getText() === 'span');
  assert.ok(crumb && classes(crumb).includes('pointer-coarse:min-w-0'));
});

// Links that stand on their own, by file and the text between their tags.
const standalone: [file: string, text: string, count?: number][] = [
  ['needs.tsx', 'Open'],
  ['needs.tsx', "{d.title || 'Untitled'}"],
  ['features.tsx', 'Manage relationships'],
  ['pages-projects.tsx', 'Open full structure'],
  ['pages-projects.tsx', '{f.title}', 2],
  ['structure.tsx', 'See all'],
  ['structure.tsx', 'Back to Structure'],
  ['structure.tsx', 'repo ↗'],
  ['structure.tsx', "{p.title || 'Untitled'}"],
  ['structure.tsx', '{p.title}', 2],
  ['structure.tsx', '{project.title}'],
  ['structure.tsx', '{k.title}'],
  ['structure.tsx', '{f.title}'],
  ['planning.tsx', '{f!.title}'],
  ['planning.tsx', '📄 {d.title}'],
];
for (const [file, text, count = 1] of standalone) {
  test(`touch width: ${file} link ${text} has a 44px tap area`, () => {
    const found = tags(file, 'Link', 'a').filter((t) => inside(t) === text);
    assert.equal(found.length, count);
    for (const t of found) assert.ok(classes(t).includes('tap-link'), t.getText().slice(0, 140));
  });
}

const inSentences: [file: string, text: string][] = [
  ['assistant.tsx', 'Open it'],
  ['assistant.tsx', 'Settings'],
  ['features.tsx', '{x.other.title}'],
  ['pages-projects.tsx', 'Review it'],
  ['pages-projects.tsx', 'Review them'],
  ['pages-projects.tsx', "{issuesOpen} open issue{issuesOpen === 1 ? '' : 's'}"],
  ['planning.tsx', 'whole-project roadmap'],
];
for (const [file, text] of inSentences) {
  test(`touch width: ${file} link ${text} stays part of its sentence`, () => {
    const found = tags(file, 'Link').filter((t) => inside(t) === text);
    assert.equal(found.length, 1);
    assert.ok(!classes(found[0]).includes('tap-link'));
  });
}
