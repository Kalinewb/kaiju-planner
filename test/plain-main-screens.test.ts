// The Issues, feature and Structure pages use plain words, not developer wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../web/src/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');
const everything = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map(read).join('\n');

test('the Issues page button says "Copy for Claude Code"', () => {
  assert.match(read('issues.tsx'), />Copy for Claude Code<\/CopyButton><Button variant="primary" onClick=\{\(\) => setDrawer\('new'\)\}>Report an issue</);
  assert.ok(!everything.includes('Copy as Markdown for Claude Code'), 'the old button text is gone');
});

test('a feature page does not show a "Started in" line under its title', () => {
  assert.ok(!everything.includes('Started in'), 'no "Started in" text anywhere in the app');
  assert.ok(!/<PageHeader title=\{e\.title \|\| 'Untitled feature'\}[^\n]*help=/.test(read('features.tsx')), 'the feature title has no help line');
});

test('the Structure roll-up tick box explains itself in plain words', () => {
  assert.ok(read('structure.tsx').includes('> Also show what is in the components inside this one</label>'));
  assert.ok(!everything.includes('Include everything inside it'), 'the old tick box text is gone');
});

test('the README quotes the new texts, not the old ones', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('Also show what is in the components inside this one'));
  assert.ok(readme.includes('**Copy for Claude Code**'));
  assert.ok(!readme.includes('Include everything inside it'));
  assert.ok(!readme.includes('Copy as Markdown for Claude Code'));
});
