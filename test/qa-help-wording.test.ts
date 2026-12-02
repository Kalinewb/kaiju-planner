// The QA page's help text says "component", not "plugin": plain words for people who are not advanced users.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('QA page help says one per component, not one per plugin', () => {
  const src = readFileSync(new URL('../web/src/qa.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('one per feature, one per component, whatever fits'));
  assert.ok(!src.includes('one per plugin'));
});
