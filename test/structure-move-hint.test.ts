// The line under the Structure tree must say where Move really is: inside each row's Actions menu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');

test('the Structure hint says to choose Actions, then Move', () => {
  assert.match(source, /Drag a row onto another to move it inside that one, or choose Actions, then Move\./);
  assert.doesNotMatch(source, /or press Move/);
});

test('Move is a choice inside the row\'s Actions menu, as the hint says', () => {
  const menu = source.slice(source.indexOf('<RowMenu'), source.indexOf('</RowMenu>'));
  assert.match(menu, /onClick=\{onMove\}/);
});
