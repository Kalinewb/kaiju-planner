import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/** Every piece of text a person could read or hear in a file: JSX text, string and template literals
 *  (not class names, import paths or one-word field keys). */
function visibleStrings(file: string, kind: ts.ScriptKind): string[] {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isJsxAttribute(n) && ['className', 'key', 'to', 'href', 'rel', 'target', 'type'].includes(n.name.getText())) return;
    if (ts.isJsxText(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      const s = n.text.trim();
      if (s && !/^[a-z_]+$/.test(s)) out.push(s);
    }
    n.forEachChild(walk);
  };
  walk(source);
  return out;
}

const table = visibleStrings('../web/src/structure.tsx', ts.ScriptKind.TSX);
const schema = visibleStrings('../shared/schema.ts', ts.ScriptKind.TS);

test('structure words: no visible text on the Structure page says stale or repo', () => {
  const bad = table.filter((s) => /stale|repo/i.test(s));
  assert.deepEqual(bad, []);
});

test('structure words: no label or help in the shared schema says stale or repo', () => {
  const bad = schema.filter((s) => /stale|repo/i.test(s));
  assert.deepEqual(bad, []);
});

test('structure words: the filter, link, headers and empty cell use plain words', () => {
  const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
  assert.ok(table.some((s) => s.includes('Only not checked in the last 30 days')), 'filter label');
  assert.ok(table.includes('Code ↗'), 'link text');
  assert.match(text, /aria-label=\{`Open code for \$\{p\.title\}`\}/, 'link names its component');
  assert.ok(table.includes('Installed?') && table.includes('Last checked'), 'column headers');
  assert.ok(!table.includes('Install state') && !table.includes('Info checked'), 'old headers gone');
  assert.match(text, /const dot = <span[^>]*>—<span className="sr-only">Not set<\/span><\/span>/, 'empty cell');
  assert.ok(!text.includes('>·</span>'), 'no bare dot for an empty cell');
});
