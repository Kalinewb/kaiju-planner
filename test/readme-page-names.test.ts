// Page names are written in sentence case, as the menu does: the README and the app's screens never use the Title Case forms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const TITLE_CASE = /Planning Assistant|Change History|Project Definition|Technical Debt|My Projects/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.(tsx?|css|html)$/.test(e.name) ? [join(dir, e.name)] : []);
}

for (const file of ['README.md', ...sources('web/src')]) {
  test(`${file} writes page names in sentence case`, () => {
    const bad = readFileSync(file, 'utf8').split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => TITLE_CASE.test(l));
    assert.deepEqual(bad.map(([n]) => n), [], `${file}: use "Planning assistant", "Change history", "Project definition", "Technical debt", "My projects"`);
  });
}
