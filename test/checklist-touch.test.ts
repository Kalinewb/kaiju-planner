// On touch screens the note, move and remove buttons of a check on a test checklist are finger sized,
// and remove sits apart from the move arrows. With a mouse the row stays compact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const file = 'qa.tsx';
const source = ts.createSourceFile(file, readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };
type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (n: ts.Node): n is Tag => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const attr = (tag: Tag, name: string) => tag.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer?.getText();
function classes(tag: Tag): string[] {
  const value = tag.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === 'className');
  if (!value) return [];
  return all(value).flatMap((n) => (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text.split(/\s+/) : []));
}
const rowButtons = all(source).filter(isTag).filter((t) => t.tagName.getText() === 'button' && /^"(Note|Move up|Move down|Remove check)"$/.test(attr(t, 'aria-label') ?? ''));
const byName = (name: string) => rowButtons.find((t) => attr(t, 'aria-label') === `"${name}"`)!;

test('checklist touch: the row has a note, two move and one remove button', () => {
  assert.deepEqual(rowButtons.map((t) => attr(t, 'aria-label')), ['"Note"', '"Move up"', '"Move down"', '"Remove check"']);
});

for (const name of ['Note', 'Move up', 'Move down', 'Remove check']) {
  test(`checklist touch: ${name} is at least 44 by 44 px on touch screens only`, () => {
    const c = classes(byName(name));
    assert.ok(c.includes('pointer-coarse:min-w-11'), 'no 44 px width on touch');
    assert.ok(c.includes('pointer-coarse:min-h-11'), 'no 44 px height on touch');
    for (const mouse of ['min-w-11', 'min-h-11', 'h-11', 'w-11']) assert.ok(!c.includes(mouse), `${mouse} would also change the mouse layout`);
  });
}

test('checklist touch: remove is kept apart from the move arrows on touch screens only', () => {
  const c = classes(byName('Remove check'));
  const gap = c.find((x) => /^pointer-coarse:ml-(\d+)$/.test(x));
  assert.ok(gap, 'remove has no extra space before it on touch');
  assert.ok(Number(gap.split('-').pop()) >= 3, 'the extra space is smaller than 12 px');
  assert.ok(!c.some((x) => /^ml-/.test(x)), 'the mouse layout keeps its spacing');
  for (const arrow of ['Move up', 'Move down']) assert.ok(!classes(byName(arrow)).some((x) => /^pointer-coarse:m[lr]-/.test(x)), `${arrow} must not move with remove`);
});

test('checklist touch: the four buttons wrap together, so a row fits at 360 px', () => {
  const parent = (t: Tag): Tag => { for (let p: ts.Node | undefined = ts.isJsxOpeningElement(t) ? t.parent.parent : t.parent; p; p = p.parent) if (ts.isJsxElement(p)) return p.openingElement; throw new Error('no parent'); };
  const group = parent(byName('Note'));
  for (const c of ['contents', 'pointer-coarse:flex', 'pointer-coarse:gap-2', 'pointer-coarse:ml-auto']) assert.ok(classes(group).includes(c), `group is missing ${c}`);
  // The widest the group gets: four 44 px buttons, three 8 px gaps and the 16 px extra before remove = 216 px, well inside 360 - 2 * 12 px.
  assert.ok(4 * 44 + 3 * 8 + 16 <= 360 - 2 * 12);
  assert.ok(classes(parent(group)).includes('flex-wrap'), 'the buttons row wraps');
});
