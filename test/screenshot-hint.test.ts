import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addPicturesHint } from '../web/src/screenshot-hint.ts';

test('touch: tap Add pictures, no dropping and no keys', () => {
  const h = addPicturesHint({ platform: 'iPhone', userAgent: 'iPhone', touch: true });
  for (const s of [h.help, h.drop]) {
    assert.match(s, /Tap Add pictures to choose photos or files/);
    assert.doesNotMatch(s, /drop|Ctrl|⌘|paste|press/i);
  }
});

test('Mac, iPhone and iPad keyboards say ⌘V', () => {
  for (const platform of ['MacIntel', 'iPad', 'iPhone']) {
    const h = addPicturesHint({ platform, userAgent: '', touch: false });
    assert.match(h.help, /⌘V/); assert.match(h.drop, /⌘V/);
    assert.doesNotMatch(h.drop, /Ctrl/);
  }
});

test('other computers say Ctrl+V', () => {
  const h = addPicturesHint({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)', touch: false });
  assert.match(h.help, /Ctrl\+V/); assert.match(h.drop, /Ctrl\+V/);
  assert.match(h.drop, /Drop pictures here/);
});

test('the Screenshots page uses the helper and the viewer shows a localised date', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'looks.tsx'), 'utf8');
  assert.doesNotMatch(src, /Ctrl\+V/);
  assert.match(src, /addPicturesHint\(/);
  assert.match(src, /Taken \$\{fmtDay\(shot\.data\.taken_on\)\}/);
});
