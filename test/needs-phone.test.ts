// On a phone the search and filters on "Needs you" must never make the page wider than the screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', 'web', 'src');
const lines = readFileSync(join(src, 'needs.tsx'), 'utf8').split('\n');
const css = readFileSync(join(src, 'styles.css'), 'utf8');

/** The index of the one line that contains `needle`. */
function at(needle: string): number {
  const found = lines.flatMap((l, i) => (l.includes(needle) ? [i] : []));
  assert.equal(found.length, 1, `expected one line with ${needle}`);
  return found[0];
}
/** The classes of the first element on a line. */
const classes = (i: number) => /className="([^"]*)"/.exec(lines[i])?.[1].split(/\s+/) ?? [];
/** Classes that set a width at every screen size, so also on a phone. */
const phoneWidths = (used: string[]) => used.filter((c) => /^!?(min-)?w-/.test(c) && !['w-full', '!w-full', 'min-w-0'].includes(c));

const search = at('aria-label="Search drafts"');
const type = at('aria-label="Type"');
const component = at('aria-label="Component"');

test('needs phone: inputs and drop-downs are full width unless a screen size says otherwise', () => {
  assert.match(css, /^input, textarea, select \{[^}]*\bwidth: 100%;/m);
});

test('needs phone: search and filters take the full row on a phone and keep their desktop width', () => {
  for (const [i, desktop] of [[search, 'sm:!w-40'], [type, 'sm:!w-auto'], [component, 'sm:!w-auto']] as const) {
    assert.deepEqual(phoneWidths(classes(i)), [], lines[i].trim().slice(0, 100));
    assert.ok(classes(i).includes(desktop), `missing ${desktop}: ${lines[i].trim().slice(0, 100)}`);
  }
});

test('needs phone: a long component path cannot make a drop-down wider than the page', () => {
  for (const i of [type, component]) assert.ok(classes(i).includes('max-w-full'), `missing max-w-full: ${lines[i].trim().slice(0, 100)}`);
});

test('needs phone: the box around the filters can shrink to the screen', () => {
  const box = classes(search - 1);
  for (const c of ['flex', 'flex-wrap', 'w-full', 'min-w-0', 'sm:w-auto']) assert.ok(box.includes(c), `missing ${c} on the box around the filters`);
});

test('needs phone: the open list still shows each whole path', () => {
  assert.ok(lines[component].includes('<option key={o.id} value={o.id}>{o.label}</option>'));
});
