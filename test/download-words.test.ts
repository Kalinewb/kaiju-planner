// The same two words for the same two actions: the feature brief and the Design tab both say
// "Copy for Claude Code" and "Download as a file", and the README uses the same words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const web = new URL('../web/src/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, web), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

for (const [screen, file] of [['feature brief', 'features.tsx'], ['Design tab', 'designer.tsx']]) {
  test(`the ${screen} says "Copy for Claude Code" and "Download as a file"`, () => {
    const src = read(file);
    assert.ok(src.includes('>Copy for Claude Code<'));
    assert.ok(src.includes('>Download as a file<'));
  });
}

test('the old button words are gone from the web app and the README', () => {
  const sources = readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(tsx?|css|html)$/.test(f));
  const texts = [...sources.map((f) => [f, read(f)]), ['README.md', readme]];
  for (const [name, text] of texts) {
    for (const old of ['Copy as Markdown', 'Download .md', 'Export as file', '>Copy spec<']) {
      assert.ok(!text.includes(old), `${name} still says "${old}"`);
    }
  }
});
