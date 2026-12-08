// On a phone the search and filters on "Needs you" must never make the page wider than the screen.
// A draft's name also gets a row of its own there.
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

const name = at('onClick={() => expand(d.id)}');

test('needs phone: a draft name takes the whole row, so the badge and buttons go below it', () => {
  const used = classes(name);
  // The row wraps, and the name is as wide as the row less the tick box, so nothing else fits beside it.
  assert.ok(lines.slice(0, name).findLast((l) => l.includes('<div'))!.includes('flex flex-wrap'));
  for (const c of ['min-w-[calc(100%-max(2.75rem,44px))]', 'flex-1', 'break-words']) assert.ok(used.includes(c), `missing ${c}`);
  // The component and reason go under the name instead of squeezing beside it.
  for (const c of ['block', 'sm:inline', 'sm:ml-2']) assert.ok(classes(name + 2).includes(c), `missing ${c}`);
  assert.ok(!classes(name + 2).includes('ml-2'));
});

test('needs phone: from 640px a draft stays on one line', () => {
  assert.ok(classes(name).includes('sm:min-w-0'));
});
