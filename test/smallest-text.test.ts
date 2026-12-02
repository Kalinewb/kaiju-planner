import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// text-xs (12 px) is the smallest text size in the app screens. The drawn preview of the UI builder
// uses inline fontSize values on purpose and is not covered here.
const FILES = ['App.tsx', 'assistant.tsx', 'issues.tsx', 'ui.tsx', 'designer.tsx'];

test('no app screen uses text smaller than text-xs', () => {
  for (const f of FILES) {
    const lines = readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8').split('\n');
    lines.forEach((line, i) => {
      assert.doesNotMatch(line, /text-\[(\d|1[01])px\]/, `${f}:${i + 1} uses a size below text-xs`);
    });
  }
});

const src = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('the search shortcut hint uses text-xs', () => {
  assert.match(src('App.tsx'), /<kbd[^>]*text-xs[^>]*>\{searchShortcut/);
});

test('badges use text-xs', () => {
  assert.match(src('assistant.tsx'), /text-xs font-medium text-ai">AI suggestion/);
  assert.match(src('issues.tsx'), /py-0\.5 text-xs font-medium/);
  assert.equal((src('ui.tsx').match(/px-1\.5 py-0\.5 text-xs font-medium/g) || []).length, 2);
});

test('the outline group label and the if and column badges use text-xs', () => {
  const d = src('designer.tsx');
  assert.match(d, /'px-1 text-xs font-semibold uppercase'/);
  assert.equal((d.match(/rounded bg-sunken px-1 text-xs text-muted/g) || []).length, 2);
});

test('the preview renderer keeps its own inline sizes', () => {
  assert.match(src('designer.tsx'), /fontSize/);
});

test('badges stay on one line and rows can wrap, so nothing clips at 360 px', () => {
  assert.match(src('issues.tsx'), /whitespace-nowrap[^']*text-xs/);
  assert.match(src('ui.tsx'), /whitespace-nowrap rounded bg-accent-soft px-1\.5 py-0\.5 text-xs/);
});
