// On a 360 to 414 px phone the state tabs, the severity drop-down and the search box on Issues fill the width like the
// cards around them, and every issue row has the same layout. The issue "Short title" hint uses an everyday example.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS } from '../shared/schema.ts';

const root = join(import.meta.dirname, '..');
const lines = readFileSync(join(root, 'web', 'src', 'issues.tsx'), 'utf8').split('\n');
const css = readFileSync(join(root, 'web', 'src', 'styles.css'), 'utf8');

/** The index of the one line that contains `needle`. */
function at(needle: string): number {
  const found = lines.flatMap((l, i) => (l.includes(needle) ? [i] : []));
  assert.equal(found.length, 1, `expected one line with ${needle}`);
  return found[0];
}
/** The classes of the first element on a line that has `marker` in its tag. */
function classesOf(i: number, marker: string): string[] {
  const tag = new RegExp(`<[a-z]+[^<>]*${marker}[^<>]*>`).exec(lines[i])?.[0] ?? '';
  return /className="([^"]*)"/.exec(tag)?.[1].split(/\s+/) ?? [];
}
/** Classes that set a width at every screen size, so also on a phone. */
const phoneWidths = (used: string[]) => used.filter((c) => /^!?(min-)?w-/.test(c) && !['w-full', '!w-full', 'min-w-0'].includes(c));

test('issues phone: inputs and drop-downs are full width unless a screen size says otherwise', () => {
  assert.match(css, /^input, textarea, select \{[^}]*\bwidth: 100%;/m);
});

test('issues phone: the search box and severity filter set no fixed width on a phone', () => {
  const search = classesOf(at('aria-label="Search issues"'), 'aria-label="Search issues"');
  assert.deepEqual(phoneWidths(search), []);
  assert.ok(search.includes('sm:!w-48'), 'the search box keeps its desktop width');
  const severity = classesOf(at('aria-label="Severity"'), 'aria-label="Severity"');
  assert.deepEqual(phoneWidths(severity), []);
  assert.ok(severity.includes('sm:!w-auto') && severity.includes('max-w-full'));
});

test('issues phone: the state tabs share the row on a phone and wrap instead of running off it', () => {
  const list = classesOf(at('role="group"'), 'role="group"');
  for (const c of ['w-full', 'flex-wrap', 'sm:w-auto']) assert.ok(list.includes(c), `filter group lacks ${c}`);
  // The tab's classes are built with cx(), so read them out of its string.
  const tab = /cx\('([^']*)'/.exec(lines[at('aria-pressed=')])?.[1].split(/\s+/) ?? [];
  assert.ok(tab.includes('flex-auto') && tab.includes('sm:flex-none'), 'each tab grows to fill its row on a phone');
});

test('issues phone: no fixed width remains in the filter row', () => {
  const row = lines.slice(at('role="group"') - 1, at('aria-label="Search issues"') + 1).join('\n');
  assert.ok(!/(?<![:\w!-])!?w-\d/.test(row), 'a plain w-<number> class would fix the width on a phone');
});

test('issues phone: every row has the same layout, with the title on its own line on a phone', () => {
  const rows = lines.filter((l) => l.includes('onClick={() => setDrawer(r)}'));
  assert.equal(rows.length, 1, 'one row template draws every issue');
  const title = classesOf(at('{r.issue.title ||'), 'break-words');
  for (const c of ['order-first', 'basis-full', 'min-w-0', 'break-words', 'sm:order-none', 'sm:basis-auto']) assert.ok(title.includes(c), `title lacks ${c}`);
  // The comment count and the status sit in one group that is always drawn, so a row with no comments lines up the same.
  assert.ok(lines[at('title="Comments"')].includes('<StatusBadge'));
});

test('issues phone: the Short title hint uses an everyday example', () => {
  const name = KINDS.issue.fields.find((f) => f.key === 'name');
  assert.equal(name?.label, 'Short title');
  assert.equal(name?.help, 'One line, for example "Save button does nothing on the Settings page".');
});

test('issues phone: the old example title is gone from the app and the README', () => {
  const gone = 'Eject leaves monitors off';
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]));
  const files = [...['shared', 'web', 'server', 'mcp'].flatMap((d) => walk(join(root, d))), join(root, 'README.md')].filter((f) => /\.(ts|tsx|md|css|html|json)$/.test(f));
  for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes(gone), `${f} still has the old example`);
});
