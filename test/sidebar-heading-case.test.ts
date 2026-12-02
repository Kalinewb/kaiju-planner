import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');

function summaryClass(label: string): string {
  const m = src.match(new RegExp(`<summary className="([^"]*)">${label}</summary>`));
  assert.ok(m, `sidebar heading "${label}" not found`);
  return m[1];
}

for (const label of ['Whole project', 'More']) {
  test(`sidebar heading "${label}" is sentence case, not all capitals`, () => {
    const cls = summaryClass(label);
    assert.doesNotMatch(cls, /\buppercase\b/);
    assert.doesNotMatch(cls, /\btracking-wide\b/);
    for (const keep of ['text-xs', 'font-semibold', 'text-muted']) assert.match(cls, new RegExp(`\\b${keep}\\b`));
  });
}

test('both sidebar groups still fold (<details> with a <summary>)', () => {
  assert.match(src, /<details[^>]*>\s*<summary className="[^"]*">Whole project<\/summary>/);
  assert.match(src, /<details[^>]*>\s*<summary className="[^"]*">More<\/summary>/);
});
