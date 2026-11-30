import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { createInstall } from '../web/src/install-guide.ts';
import type { InstallStep } from '../web/src/install-guide.ts';
import { BAR_COLOURS, paintBar } from '../web/src/bar-colour.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const card: string = '../web/src/install-card.tsx';
const { InstallHelp } = await import(card);
const render = (step: InstallStep, secure = true): string => renderToStaticMarkup(createElement(InstallHelp, { step, secure, onInstall: () => {} }));
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** A browser's install offer that answers as told, and counts how often it was opened. */
function offer(answer: 'accepted' | 'dismissed' | 'broken') {
  let opened = 0;
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: async () => { opened++; if (answer === 'broken') throw new Error('InvalidStateError'); },
    userChoice: Promise.resolve({ outcome: answer === 'accepted' ? 'accepted' as const : 'dismissed' as const }),
  });
  return { event, opened: () => opened };
}

function started() {
  const win = new EventTarget(), install = createInstall(), seen: InstallStep[] = [];
  install.listen(win);
  install.subscribe(() => seen.push(install.step()));
  return { win, install, seen };
}

test('install: nothing is offered until the browser offers it', async () => {
  const { install, seen } = started();
  assert.equal(install.step(), 'none');
  await install.ask();
  assert.deepEqual(seen, []);
});

test('install: an offer is kept for the button, and accepting it says installed', async () => {
  const { win, install, seen } = started(), o = offer('accepted');
  win.dispatchEvent(o.event);
  assert.equal(install.step(), 'offered');
  assert.ok(o.event.defaultPrevented);
  assert.equal(o.opened(), 0, 'nothing opens before the button is pressed');
  const done = install.ask();
  assert.equal(o.opened(), 1, 'opened straight from the click');
  await done;
  assert.deepEqual(seen, ['offered', 'asking', 'installed']);
});

test('install: each offer is used once, and a new one brings the button back', async () => {
  const { win, install } = started(), first = offer('dismissed');
  win.dispatchEvent(first.event);
  await Promise.all([install.ask(), install.ask()]);
  await install.ask();
  assert.equal(first.opened(), 1);
  assert.equal(install.step(), 'declined');
  win.dispatchEvent(offer('accepted').event);
  assert.equal(install.step(), 'offered');
});

test('install: a browser that refuses to open its question ends in failed', async () => {
  const { win, install } = started();
  win.dispatchEvent(offer('broken').event);
  await install.ask();
  assert.equal(install.step(), 'failed');
});

test('install: installing from the browser menu removes the button', async () => {
  const { win, install } = started(), o = offer('accepted');
  win.dispatchEvent(o.event);
  win.dispatchEvent(new Event('appinstalled'));
  assert.equal(install.step(), 'installed');
  await install.ask();
  assert.equal(o.opened(), 0);
});

test('install: a late answer does not override a newer offer', async () => {
  const { win, install } = started();
  win.dispatchEvent(offer('dismissed').event);
  const done = install.ask();
  win.dispatchEvent(offer('accepted').event);
  await done;
  assert.equal(install.step(), 'offered');
});

test('install help: the finger-sized Install button shows only while the browser offers it', () => {
  assert.match(render('offered'), /<button[^>]*min-h-11[^>]*>Install<\/button>/);
  assert.match(render('asking'), /<button[^>]*disabled=""[^>]*>Install<\/button>/);
  for (const step of ['none', 'installed', 'declined', 'failed'] as const) assert.ok(!render(step).includes('<button'), step);
});

test('install help: the iPhone and iPad steps always show', () => {
  for (const secure of [true, false]) assert.match(render('none', secure), /iPhone or iPad:<\/strong> Tap Share, then Add to Home Screen\./);
});

test('install help: the https sentence shows only on a page that is not secure', () => {
  assert.match(render('none', false), /Installing needs an https address/);
  assert.ok(!render('none', false).includes('No Install button'));
  assert.ok(!render('none', true).includes('https'));
  assert.ok(!render('offered', true).includes('https'));
});

test('install help: every ending says what happened, and what to do if it did not work', () => {
  assert.match(render('installed'), /role="status"[^>]*>Kaiju is installed\./);
  assert.match(render('declined'), /was not installed\. To try again, reload this page/);
  assert.match(render('failed'), /could not start the install\. Reload this page/);
});

test('install: the app listens from the start, and Settings shows the section', () => {
  assert.match(read('web/src/main.tsx'), /install\.listen\(window\)[\s\S]*createRoot/);
  assert.match(read('web/src/pages-misc.tsx'), /<InstallCard \/>/);
});

test('install: the README gives the same steps', () => {
  const readme = read('README.md');
  assert.match(readme, /\*\*Settings\*\* and find \*\*Install as an app\*\*/);
  assert.match(readme, /tap \*\*Share\*\*, then \*\*Add to Home Screen\*\*/);
  assert.match(readme, /Installing needs an https address/);
});

/** The two theme-color tags of index.html, as far as paintBar uses them. */
function page() {
  const tags = [...read('web/index.html').matchAll(/<meta name="theme-color"[^>]*content="([^"]+)"/g)].map((m) => {
    const tag = { content: m[1], setAttribute: (name: string, value: string) => { assert.equal(name, 'content'); tag.content = value; } };
    return tag;
  });
  return { tags, querySelectorAll: (s: string) => { assert.equal(s, 'meta[name="theme-color"]'); return tags; } };
}

test('bar colour: a light or dark choice wins on both light and dark devices', () => {
  const p = page();
  for (const choice of ['dark', 'light', 'dark'] as const) {
    paintBar(p, choice);
    assert.deepEqual(p.tags.map((t) => t.content), [BAR_COLOURS[choice], BAR_COLOURS[choice]]);
  }
});

test('bar colour: without a choice the browser bar keeps following the device', () => {
  const p = page();
  for (const choice of [undefined, '', 'purple']) paintBar(p, choice);
  assert.deepEqual(p.tags.map((t) => t.content), [BAR_COLOURS.light, BAR_COLOURS.dark]);
});

test('bar colour: the colours are the header colours of the two looks', () => {
  const css = read('web/src/styles.css');
  assert.equal(css.match(/^:root \{[\s\S]*?--panel: (#[0-9a-f]{6})/m)![1], BAR_COLOURS.light);
  assert.equal(css.match(/:root\[data-theme="dark"\] \{[\s\S]*?--panel: (#[0-9a-f]{6})/)![1], BAR_COLOURS.dark);
});

test('bar colour: it is set at start-up and when the look is switched', () => {
  assert.match(read('web/src/main.tsx'), /paintBar\(document, document\.documentElement\.dataset\.theme\)/);
  assert.match(read('web/src/App.tsx'), /dataset\.theme = n; paintBar\(document, n\)/);
});
