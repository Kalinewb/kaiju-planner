import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', 'web', 'src');
const read = (f: string) => readFileSync(join(src, f), 'utf8');
const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** The text inside the `@media (pointer: coarse) { ... }` blocks. */
function touchBlocks(text: string): string {
  const out: string[] = [];
  const re = /@media\s*\(pointer:\s*coarse\)\s*\{/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 1, i = re.lastIndex;
    while (depth && i < text.length) { if (text[i] === '{') depth++; else if (text[i] === '}') depth--; i++; }
    out.push(text.slice(re.lastIndex, i - 1));
  }
  return out.join('\n');
}
const rules = [...touchBlocks(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
const fields = ['input', 'select', 'textarea'];

/** Each `<input>`, `<select>` and `<textarea>` opening tag. A `>` inside `{...}` (as in `=>`) does not end it. */
function fieldTags(text: string): string[] {
  return [...text.matchAll(/<(?:input|select|textarea)\b/g)].map((m) => {
    let depth = 0, i = m.index;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++; else if (text[i] === '}') depth--; else if (text[i] === '>' && !depth) break;
    }
    return text.slice(m.index, i + 1);
  });
}

test('touch text size: input, select and textarea use at least 16px, so iOS does not zoom', () => {
  for (const field of fields) {
    const rule = rules.find((r) => !r.selector.includes('.') && new RegExp(`(^|,\\s*)${field}(?=$|\\s*,|:where\\()`).test(r.selector) && /font-size/.test(r.body));
    assert.ok(rule, `no touch font size for ${field}`);
    assert.ok(Number(/font-size:\s*(\d+(?:\.\d+)?)px/.exec(rule.body)?.[1]) >= 16, `${field} text is smaller than 16px`);
  }
});

test('touch text size: the design preview keeps its own field sizes', () => {
  const reset = rules.find((r) => r.selector.startsWith('.design-preview') && /font-size:\s*revert-layer/.test(r.body));
  assert.ok(reset, 'no design preview font size reset');
  for (const field of fields) assert.match(reset.selector, new RegExp(`\\b${field}\\b`));
});

test('touch text size: no field forces smaller text with an important class', () => {
  const tags = readdirSync(src).filter((f) => f.endsWith('.tsx')).flatMap((f) => fieldTags(read(f)).map((tag) => ({ f, tag })));
  assert.ok(tags.length > 20, 'the fields were not found');
  for (const { f, tag } of tags) assert.ok(!/!text-(xs|sm)\b|\btext-(xs|sm)!/.test(tag), `${f}: ${tag}`);
});
