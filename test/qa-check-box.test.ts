// A check's text can be edited. With a mouse its box shows on hover; touch and keyboard have no hover, so it must show there too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from 'tailwindcss';

const web = join(import.meta.dirname, '..', 'web', 'src');
const input = /<textarea aria-label="Check" className="([^"]*)"/.exec(readFileSync(join(web, 'qa.tsx'), 'utf8'));
assert.ok(input, 'the Check box was not found');
const classes = input[1].split(' ');

/** The CSS Tailwind writes for one of the box's classes. */
async function rule(name: string): Promise<string> {
  assert.ok(classes.includes(name), `the Check box lacks ${name}`);
  const compiler = await compile('@theme { --color-field: var(--field); } @tailwind utilities;');
  return compiler.build([name]).replace(/\s+/g, ' ');
}

test('check box: it has a visible border on touch screens', async () => {
  assert.match(await rule('pointer-coarse:!border-field'), /@media \(pointer: coarse\) \{ [^{}]*\{ border-color: var\(--color-field\) !important;/);
});

test('check box: it has a visible border when reached by keyboard', async () => {
  assert.match(await rule('focus-visible:!border-field'), /:focus-visible \{ border-color: var\(--color-field\) !important;/);
});

test('check box: with a mouse it stays calm until hovered or focused', () => {
  assert.ok(classes.includes('!border-transparent') && classes.includes('hover:!border-field'));
  assert.ok(!classes.includes('!border-field') && !classes.includes('border-field'));
});
