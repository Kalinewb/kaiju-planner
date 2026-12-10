// Roadmap dates read as dates, a missing record is named in words, and a collection is searched by what it says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { fmtDay } from '../web/src/dates.ts';
import { matchesSearch } from '../shared/search.ts';

const read = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('dates: the day that was entered is shown in every time zone', (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 2, 1)));
  for (const tz of ['America/Los_Angeles', 'Pacific/Auckland']) {
    process.env.TZ = tz;
    assert.equal(fmtDay('2026-03-01'), expected, tz);
  }
});

test('dates: anything that is not a real date is shown as written', () => {
  for (const written of ['next spring', '2026-02-31', '2026-13-01', '2026-3-1', '2026-03-01T10:00:00Z', '']) assert.equal(fmtDay(written), written);
});

test('search: the words in a record match, the names of its fields do not', () => {
  const doc = { kind: 'doc', title: 'Backups', data: { name: 'Backups', section: 'General', body: 'Copy the database nightly' } };
  const debt = { kind: 'debt', title: 'Old export', data: { name: 'Old export', description: 'Writes one file at a time', why_matters: '' } };
  for (const q of ['backups', 'NIGHTLY', 'general']) assert.ok(matchesSearch(doc, q), q);
  assert.ok(matchesSearch(debt, 'one file'));
  for (const q of ['name', 'section', 'description']) for (const e of [doc, debt]) assert.ok(!matchesSearch(e, q), q);
  assert.ok(matchesSearch({ ...doc, data: { ...doc.data, body: 'See the section about names' } }, 'section'));
});

test('search: the Decisions, Documents and Technical debt pages use that match', () => {
  const page = read('pages-misc.tsx');
  assert.match(page, /matchesSearch\(e, q\)/);
  assert.doesNotMatch(page, /JSON\.stringify\(e\.data\)/);
});

/** The phase dates a piece of screen text would show exactly as stored. A condition is not shown, and a call formats what it is given. */
function rawDates(n: ts.Expression): string[] {
  if (ts.isPropertyAccessExpression(n)) return /\.data\.(start|end)$/.test(n.getText()) ? [n.getText()] : [];
  if (ts.isParenthesizedExpression(n)) return rawDates(n.expression);
  if (ts.isConditionalExpression(n)) return [...rawDates(n.whenTrue), ...rawDates(n.whenFalse)];
  if (ts.isTemplateExpression(n)) return n.templateSpans.flatMap((s) => rawDates(s.expression));
  if (!ts.isBinaryExpression(n)) return [];
  return n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? rawDates(n.right) : [...rawDates(n.left), ...rawDates(n.right)];
}
function rawDatesShown(file: string, text = read(file)): string[] {
  const out: string[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isJsxExpression(n) && n.expression && !ts.isJsxAttribute(n.parent)) out.push(...rawDates(n.expression));
    ts.forEachChild(n, walk);
  };
  walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return out;
}

test('dates: no screen shows a phase date as stored', () => {
  assert.deepEqual(rawDatesShown('x.tsx', "<p>{p.data.start || '…'} to {p.data.end}</p>"), ['p.data.start', 'p.data.end']);
  for (const file of ['planning.tsx', 'pages-projects.tsx']) assert.deepEqual(rawDatesShown(file), [], file);
});

test('roadmap: a record that cannot be found is described in words, not "?"', () => {
  const page = read('planning.tsx');
  assert.doesNotMatch(page, /\?\? '\?'/);
  assert.match(page, /'a component that was deleted'/);
  assert.match(page, /'a feature that was deleted'/);
});
