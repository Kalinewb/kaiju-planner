import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// On a phone held sideways, or with the keyboard open, a box can be taller than the screen. It must then
// stop at the screen's edges and scroll inside, so that its title and its buttons can both be reached.
const src = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');
const part = (file: string, name: string) => new RegExp(`export function ${name}\\([\\s\\S]*?\\n}\\n`).exec(src(file))![0];
/** The classes of the box drawn on the dimmed screen: the element that enters as a question. */
const card = (code: string) => /className="(enter-question [^"]*)"/.exec(code)![1].split(' ');

for (const [file, name] of [['ui.tsx', 'Confirm'], ['quickadd.tsx', 'QuickAddDialog']]) {
  test(`short screens: ${name} is no taller than the screen and scrolls`, () => {
    const code = part(file, name);
    // The dimmed layer is exactly the screen, so "full" height of it is the most the box can have.
    assert.match(code, /className="fixed inset-0 /);
    assert.ok(card(code).includes('max-h-full'), `${name} can grow past the screen`);
    assert.ok(card(code).includes('overflow-y-auto'), `${name} cannot be scrolled`);
  });
}

test('short screens: centring a question cannot cut off its top', () => {
  const code = part('ui.tsx', 'Confirm');
  // Centring a box taller than the screen puts its top out of reach, unless the box's height is limited.
  if (/fixed inset-0 [^"]*items-center/.test(code)) assert.ok(card(code).includes('max-h-full'));
});
