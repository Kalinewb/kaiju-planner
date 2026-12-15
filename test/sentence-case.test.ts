// Small labels are written in sentence case. Tailwind's `uppercase` would force capitals,
// so no class string in the web app may carry it. The design preview in designer.tsx draws
// another app's kit with inline style objects (textTransform: 'uppercase'); those are not class strings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../web/src/', import.meta.url);
const UPPER = /(^|[\s:!])uppercase(?=$|[\s])/;

// Class strings on one line: className="…", className='…', and the quoted strings inside cx(…).
function classStrings(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/className=(?:"([^"]*)"|'([^']*)')/g)) out.push(m[1] ?? m[2] ?? '');
  for (const m of line.matchAll(/\bcx\(/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    while (i < line.length && depth > 0) {
      const c = line[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      i++;
    }
    for (const s of line.slice(start, i).matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) out.push(s[1] ?? s[2] ?? s[3] ?? '');
  }
  return out;
}

test('no class string in web/src forces capitals with uppercase', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.tsx'));
  assert.ok(files.length > 10);
  const hits: string[] = [];
  for (const f of files) {
    readFileSync(new URL(f, dir), 'utf8').split('\n').forEach((line, i) => {
      if (classStrings(line).some((s) => UPPER.test(s))) hits.push(`web/src/${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], `Write labels in sentence case: remove "uppercase" (and "tracking-wide" with it) at ${hits.join(', ')}`);
});

test('the scan catches uppercase in class strings and cx calls, not inline preview styles', () => {
  assert.ok(classStrings('<div className="text-xs uppercase text-muted">').some((s) => UPPER.test(s)));
  assert.ok(classStrings(`<div className={cx('px-1 uppercase', a ? 'x' : 'y')}>`).some((s) => UPPER.test(s)));
  assert.ok(classStrings('<div className="md:uppercase">').some((s) => UPPER.test(s)));
  assert.ok(!classStrings(`<div style={{ textTransform: 'uppercase' }}>`).some((s) => UPPER.test(s)));
  assert.ok(!classStrings('<div className="normal-case">').some((s) => UPPER.test(s)));
});
