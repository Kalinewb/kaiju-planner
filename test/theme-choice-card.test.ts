// Settings → 'Light or dark': three radios in order, only while its Experimental switch is on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import type { Experimental } from '../web/src/api.ts';
import { draw as drawScreen } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { SettingsPage, ThemeChoiceCard } = await import('../web/src/pages-misc.tsx');

const dataset: { theme?: string } = {};
Object.assign(globalThis, { document: { documentElement: { dataset } } });

const on = { theme_choice: true } as Experimental;
const draw = (data: Experimental | null, error: string | null = null) => renderToStaticMarkup(createElement(ThemeChoiceCard, { settings: { data, error } }));

/** The radios as [label, checked], in the order shown. */
const radios = (html: string) => [...html.matchAll(/<label class="([^"]*)"><input type="radio"([^>]*)\/><span>([^<]*)<\/span><\/label>/g)]
  .map(([, row, input, label]) => { assert.match(row!, /\bmin-h-11\b/); return [label, input!.includes('checked=""')]; });

test('light or dark card: a fieldset with three radios in order and the this-device sentence', () => {
  const html = draw(on);
  assert.match(html, /<fieldset><legend[^>]*>Light or dark<\/legend>/);
  assert.deepEqual(radios(html), [['Same as this device', true], ['Always light', false], ['Always dark', false]]);
  assert.match(html, /<\/fieldset><p[^>]*>Saved on this phone or computer only\. Your other devices keep their own choice\.<\/p>/);
});

test('light or dark card: the checked radio is the choice on this device', (t) => {
  t.after(() => { delete dataset.theme; });
  for (const [theme, label] of [['light', 'Always light'], ['dark', 'Always dark']] as const) {
    dataset.theme = theme;
    assert.deepEqual(radios(draw(on)).filter(([, checked]) => checked), [[label, true]]);
  }
});

test('light or dark card: nothing while loading, after a failed read, or with the switch off', () => {
  assert.equal(draw(null), '');
  assert.equal(draw(null, 'Cannot reach the server'), '');
  assert.equal(draw(on, 'Cannot reach the server'), '');
  assert.equal(draw({ theme_choice: false } as Experimental), '');
});

test('Settings: the switch saves theme_choice, and the card comes and goes with it, above Experimental', async (t) => {
  const settings = { theme_choice: false };
  const answer = (url: string) => (url.endsWith('/api/experimental') ? settings : /\/api\/(tokens|entities)/.test(url) ? [] : url.endsWith('/api/ai/status') ? { models: [] } : {});
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }]);
  const box: any = await drawScreen(t, createElement(RouterProvider, { router }), answer);
  // What the card reads from the page and the device.
  Object.assign((globalThis as any).document, { documentElement: { dataset: {} } });
  Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  t.after(() => { delete (globalThis as any).matchMedia; });
  const sent: unknown[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { const change = JSON.parse(String(init.body)); sent.push(change); Object.assign(settings, change); }
    return new Response(JSON.stringify(answer(String(url))));
  }) as typeof fetch;
  const input = box.all().find((n: any) => n.attributes.role === 'switch' && n.parentNode.textContent.startsWith('Light or dark in Settings:'));
  const press = (checked: boolean) => act(async () => {
    input[Object.keys(input).find((k) => k.startsWith('__reactProps'))!].onChange({ target: { checked } });
    await new Promise((done) => setTimeout(done, 200)); // screens read again 60 ms after a change
  });
  const legend = () => box.all().findIndex((n: any) => n.nodeName === 'LEGEND' && n.textContent === 'Light or dark');
  assert.equal(legend(), -1);

  await press(true);
  assert.deepEqual(sent, [{ theme_choice: true }]);
  assert.ok(legend() >= 0, box.textContent);
  assert.ok(legend() < box.all().findIndex((n: any) => n.nodeName === 'H2' && n.textContent === 'Experimental'));
  assert.match(box.textContent, /Light or dark in Settings switched on\./);

  await press(false);
  assert.equal(legend(), -1);
});
