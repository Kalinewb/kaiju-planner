import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyText } from '../web/src/clipboard.ts';

const TEXT = 'claude mcp add --env KAIJU_PLANNER_TOKEN=secret';

/** A stand-in for a text field that remembers what was done to it. */
function fakeField(value = '') {
  return {
    value, readOnly: false, style: { cssText: '' }, attributes: {} as Record<string, string>,
    focused: false, selection: null as [number, number] | null, attached: false,
    setAttribute(k: string, v: string) { this.attributes[k] = v; },
    focus() { this.focused = true; },
    select() { this.selection = [0, this.value.length]; },
    setSelectionRange(a: number, b: number) { this.selection = [a, b]; },
    remove() { this.attached = false; },
  };
}
type Field = ReturnType<typeof fakeField>;

/** Fake the two browser objects the helper uses. `command` is what execCommand does. */
function browser(clipboard: 'works' | 'rejects' | 'missing', command: 'works' | 'refuses' | 'throws' = 'works') {
  const seen = { written: [] as string[], commands: [] as string[], created: [] as Field[], copied: [] as string[], refocused: 0 };
  const writeText = async (t: string) => { if (clipboard === 'rejects') throw new Error('NotAllowedError'); seen.written.push(t); };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: clipboard === 'missing' ? {} : { clipboard: { writeText } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    activeElement: { focus: () => { seen.refocused++; } },
    createElement: (tag: string) => { assert.equal(tag, 'textarea'); const f = fakeField(); seen.created.push(f); return f; },
    body: { appendChild: (f: Field) => { f.attached = true; } },
    execCommand: (name: string) => {
      seen.commands.push(name);
      if (command === 'throws') throw new Error('not allowed');
      if (command !== 'works') return false;
      // Like a browser: only the selected text of a field that is on the page gets copied.
      const f = seen.created.find((x) => x.attached && x.focused && x.selection);
      if (f) seen.copied.push(f.value.slice(...f.selection!));
      return true;
    },
  } });
  return seen;
}
const asField = (f: Field) => f as unknown as HTMLTextAreaElement;

test('clipboard present: writes the text and needs no fallback', async () => {
  const seen = browser('works');
  assert.equal(await copyText(TEXT), true);
  assert.deepEqual(seen.written, [TEXT]);
  assert.deepEqual(seen.commands, []);
  assert.equal(seen.created.length, 0);
});

test('clipboard missing (plain http): copies from a selected read-only field, then removes it', async () => {
  const seen = browser('missing');
  const result = copyText(TEXT);
  // Done within the click itself, before anything is waited for.
  assert.deepEqual(seen.commands, ['copy']);
  assert.equal(await result, true);
  assert.deepEqual(seen.copied, [TEXT]);
  assert.equal(seen.created.length, 1);
  assert.equal(seen.created[0].readOnly, true);
  assert.equal(seen.created[0].attached, false);
  assert.equal(seen.refocused, 1);
});

test('clipboard rejecting: falls back to the selected field', async () => {
  const seen = browser('rejects');
  assert.equal(await copyText(TEXT), true);
  assert.deepEqual(seen.copied, [TEXT]);
  assert.equal(seen.created[0].attached, false);
});

for (const clipboard of ['missing', 'rejects'] as const) {
  for (const command of ['refuses', 'throws'] as const) {
    test(`both ways failing (clipboard ${clipboard}, copy command ${command}): says it did not copy`, async () => {
      const seen = browser(clipboard, command);
      assert.equal(await copyText(TEXT), false);
      assert.equal(seen.created[0].attached, false, 'no stray field holding the text stays on the page');
    });

    test(`both ways failing (clipboard ${clipboard}, copy command ${command}): the field on screen stays selected`, async () => {
      const seen = browser(clipboard, command);
      const shown = fakeField(TEXT); shown.attached = true;
      assert.equal(await copyText(TEXT, asField(shown)), false);
      assert.deepEqual(shown.selection, [0, TEXT.length]);
      assert.equal(shown.focused, true);
      assert.equal(shown.attached, true);
      assert.equal(seen.created.length, 0);
      assert.equal(seen.refocused, 0, 'focus stays on the text, ready to be copied by hand');
    });
  }
}

const src = join(import.meta.dirname, '..', 'web', 'src');
const sources = readdirSync(src).filter((f) => /\.tsx?$/.test(f)).map((f) => ({ f, text: readFileSync(join(src, f), 'utf8') }));

test('every copy goes through the shared helper', () => {
  assert.deepEqual(sources.filter((s) => /writeText|execCommand/.test(s.text)).map((s) => s.f), ['clipboard.ts']);
});

test('the button says Copied only after a copy that worked, and explains when it did not', () => {
  const button = sources.find((s) => s.f === 'copy-button.tsx')!.text;
  assert.match(button, /if \(await copyText\(text\)\) setCopied\(true\); else setByHand\(text\);/);
  assert.match(button, /press and hold to copy/);
  assert.match(button, /selectAll\(field\.current\)/, 'the box opens with the text selected, on iPhones too');
});
