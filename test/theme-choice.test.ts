// The light or dark choice: what is stored, what the page and the browser's top bar show, and that
// 'auto' (same as the device) leaves nothing behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAR_COLOURS, followDeviceBar, paintBar } from '../web/src/bar-colour.ts';
import { applyChoice, choiceOf, subscribeTheme, themeChoice, themeShown } from '../web/src/theme.ts';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

/** A page with index.html's two theme-color tags. */
function fakeDoc(theme?: string) {
  const tags = [...html.matchAll(/<meta name="theme-color" media="([^"]+)" content="([^"]+)"/g)].map(([, media, content]) => fakeTag(media!, content!));
  const dataset: { theme?: string } = theme === undefined ? {} : { theme };
  return { documentElement: { dataset }, querySelectorAll: () => tags, colours: () => tags.map((t) => t.content) };
}
function fakeTag(media: string, content: string) {
  const tag = { content, getAttribute: (name: string) => (name === 'media' ? media : null), setAttribute: (_: string, value: string) => { tag.content = value; } };
  return tag;
}
function fakeStorage() {
  const kept = new Map<string, string>(); const written: string[] = [];
  return { kept, written, setItem: (k: string, v: string) => { written.push(v); kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
}

test('choice: only light and dark are choices, everything else follows the device', () => {
  for (const [theme, want] of [[undefined, 'auto'], ['light', 'light'], ['dark', 'dark'], ['junk', 'auto']] as const)
    assert.equal(choiceOf(fakeDoc(theme)), want);
});

test('choice: light and dark are shown, stored, painted on both bar tags and announced', () => {
  for (const choice of ['dark', 'light'] as const) {
    const doc = fakeDoc(); const storage = fakeStorage(); const win = new EventTarget(); let told = 0;
    win.addEventListener('kaiju-theme-change', () => told++);
    applyChoice(choice, { doc, storage, win });
    assert.equal(doc.documentElement.dataset.theme, choice);
    assert.deepEqual([...storage.kept], [['kaiju-theme', choice]]);
    assert.deepEqual(doc.colours(), [BAR_COLOURS[choice], BAR_COLOURS[choice]]);
    assert.equal(told, 1);
  }
});

test('choice: same as the device removes the choice and gives the bar back, and is never stored', () => {
  const doc = fakeDoc(); const storage = fakeStorage(); const win = new EventTarget(); let told = 0;
  applyChoice('dark', { doc, storage, win });
  win.addEventListener('kaiju-theme-change', () => told++);
  applyChoice('auto', { doc, storage, win });
  assert.deepEqual(doc.documentElement.dataset, {});
  assert.equal(storage.kept.size, 0);
  assert.deepEqual(storage.written, ['dark']);
  assert.deepEqual(doc.colours(), [BAR_COLOURS.light, BAR_COLOURS.dark]);
  assert.equal(told, 1);
});

test('choice: blocked storage is ignored, and the choice still takes effect', () => {
  const blocked = () => { throw new Error('storage is blocked'); };
  const doc = fakeDoc(); const win = new EventTarget(); let told = 0;
  win.addEventListener('kaiju-theme-change', () => told++);
  for (const choice of ['dark', 'light', 'auto'] as const) {
    applyChoice(choice, { doc, storage: { setItem: blocked, removeItem: blocked }, win });
    assert.equal(choiceOf(doc), choice);
  }
  assert.equal(told, 3);
});

test('bar colour: each tag gets its own device colour back, and a tag for anything else is left alone', () => {
  const doc = fakeDoc();
  paintBar(doc, 'dark');
  followDeviceBar(doc);
  assert.deepEqual(doc.colours(), ['#ffffff', '#1a1a21']);
  const other = fakeTag('(display-mode: standalone)', '#123456');
  followDeviceBar({ querySelectorAll: () => [other] });
  assert.equal(other.content, '#123456');
});

test('choice: after same as the device, the snapshots follow the device', (t) => {
  let dark = false; const listeners = new Set<() => void>();
  const query = { get matches() { return dark; }, addEventListener: (_: string, f: () => void) => { listeners.add(f); }, removeEventListener: (_: string, f: () => void) => { listeners.delete(f); } };
  const doc = fakeDoc('dark'); const win = new EventTarget(); const seen: string[] = [];
  Object.assign(globalThis, { document: doc, matchMedia: () => query });
  t.after(() => { delete (globalThis as any).document; delete (globalThis as any).matchMedia; });
  const stop = subscribeTheme(() => seen.push(themeShown()), win);
  applyChoice('auto', { doc, storage: fakeStorage(), win });
  assert.equal(themeChoice(), 'auto');
  assert.equal(themeShown(), 'light');
  dark = true; listeners.forEach((f) => f());
  assert.equal(themeShown(), 'dark');
  assert.deepEqual(seen, ['light', 'dark']);
  stop();
  assert.equal(listeners.size, 0);
});
