// Your Light or Dark choice is still there after a reload: the app's real button saves it, and
// web/public/theme.js, which runs before the page paints, puts it back.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
let deviceDark = false;
const matchMedia = (query: string) => ({ matches: query.includes('prefers-color-scheme: dark') && deviceDark, addEventListener() {}, removeEventListener() {} });
// App.tsx looks for a page and a screen query as it loads.
Object.assign(globalThis, { document: new FakeNode(9, '#document', null), matchMedia });
const appFile: string = '../web/src/App.tsx';
const { App } = await import(appFile);

const themeScript = readFileSync(new URL('../web/public/theme.js', import.meta.url), 'utf8');

/** What the browser keeps between reloads. */
function keptStorage() {
  const kept = new Map<string, string>();
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); } };
}
/** Browsers that block storage can refuse as soon as it is touched. */
const blocked = () => { throw new Error('storage is blocked'); };
const useStorage = (get: () => unknown) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, get });

/** A freshly loaded page, after theme.js has run on it: what it set on <html>. */
function reload(storage: () => unknown): { theme?: string } {
  const dataset: { theme?: string } = {};
  const context = Object.defineProperty({ document: { documentElement: { dataset } } }, 'localStorage', { get: storage });
  vm.runInNewContext(themeScript, context);
  return dataset;
}

/** Draws the whole app on that page, and finds its two Light/Dark buttons (top bar and phone menu). */
async function open(t: TestContext, dataset: { theme?: string }) {
  const view = await draw(t, createElement(RouterProvider, { router: createMemoryRouter([{ path: '*', element: createElement(App) }], { initialEntries: ['/no-such-page'] }) }), () => {
    // Asked before the first screen is drawn: add what the whole app needs from the page.
    Object.assign(window, { scrollTo() {} });
    Object.assign(document, { documentElement: { dataset }, querySelectorAll: () => [], querySelector: () => null });
    return { loggedIn: true, passwordSet: true };
  });
  // The login check answers a moment after the first draw.
  for (let i = 0; i < 50 && !view.all().some((n) => n.nodeName === 'BUTTON'); i++) await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
  const buttons = () => view.all().filter((n) => n.nodeName === 'BUTTON' && /(Light|Dark)$/.test(n.textContent));
  assert.equal(buttons().length, 2, 'the top bar and the phone menu each have the button');
  /** The word both buttons show, without the decoration screen readers skip. */
  const word = () => {
    const words = buttons().map((b) => b.childNodes.filter((n) => n.attributes['aria-hidden'] !== 'true').map((n) => n.textContent).join('').trim());
    assert.equal(words[0], words[1]);
    return words[0];
  };
  const press = async (which = 0) => {
    const button = buttons()[which] as any;
    const props = button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => props.onClick());
  };
  return { word, press };
}

for (const [device, first, second] of [['light', 'dark', 'light'], ['dark', 'light', 'dark']] as const) {
  const name = (theme: string) => (theme === 'dark' ? 'Dark' : 'Light');
  test(`a ${device} device: choosing ${first}, then ${second}, is kept after each reload`, async (t) => {
    deviceDark = device === 'dark';
    const storage = keptStorage();
    useStorage(() => storage);
    let dataset = reload(() => storage);
    for (const choice of [first, second]) {
      const app = await open(t, dataset);
      assert.equal(app.word(), name(choice), 'the button offers the other look');
      // The top bar button one way, the phone menu button back.
      await app.press(choice === first ? 0 : 1);
      assert.equal(dataset.theme, choice);
      assert.deepEqual([...storage.kept.values()], [choice]);
      assert.equal(app.word(), name(choice === 'dark' ? 'light' : 'dark'));
      dataset = reload(() => storage);
      assert.equal(dataset.theme, choice, 'theme.js applies what the button saved');
      assert.equal((await open(t, dataset)).word(), app.word());
    }
  });
}

test('with nothing saved theme.js sets nothing, so the button follows the device', async (t) => {
  const storage = keptStorage();
  useStorage(() => storage);
  for (const [dark, word] of [[false, 'Dark'], [true, 'Light']] as const) {
    deviceDark = dark;
    const dataset = reload(() => storage);
    assert.deepEqual(dataset, {});
    assert.equal((await open(t, dataset)).word(), word);
    assert.equal(storage.kept.size, 0, 'only a press saves a choice');
  }
});

for (const [how, storage] of [
  ['cannot be touched', blocked],
  ['refuses to read and write', () => ({ getItem: blocked, setItem: blocked })],
] as const) {
  test(`when storage ${how}, the button still switches and a reload still works`, async (t) => {
    deviceDark = false;
    useStorage(storage);
    const dataset = reload(storage);
    assert.deepEqual(dataset, {});
    const app = await open(t, dataset);
    await app.press();
    assert.equal(dataset.theme, 'dark');
    assert.equal(app.word(), 'Light');
    await app.press();
    assert.equal(dataset.theme, 'light');
    assert.equal(app.word(), 'Dark');
    assert.deepEqual(reload(storage), {});
  });
}
