// In the Claude Code access form, the token name box and the level list are both as wide as the password
// boxes above (the full width of the card), so they line up when stacked. Labels and finger height stay.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, isSecureContext: true, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(FakeNode.prototype, { scrollIntoView() {}, focus() {} });
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

/** The Settings page with timers held still and an empty faked planner. */
async function settings(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url, 'http://planner').pathname;
    const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (path === '/api/auth/status') return answer({ passwordSet: true, loggedIn: true, minPassword: 12 });
    if (path === '/api/ai/status') return answer({ enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] });
    if (path === '/api/experimental') return answer({ team_page: false });
    return answer([]);
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(SettingsPage)));
  await act(async () => { t.mock.timers.tick(100); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  return {
    nameBox: () => find((n) => n.nodeName === 'INPUT' && n.attributes.id === 'token-name', 'the token name box'),
    levels: () => find((n) => n.nodeName === 'SELECT' && n.options.some((o: any) => props(o).value === 'full'), 'the power level list'),
    password: () => find((n) => n.nodeName === 'INPUT' && n.attributes.id === 'current-password', 'the current password box'),
    classes: (n: any) => String(props(n).className ?? '').split(/\s+/).filter(Boolean),
    labels: () => all().filter((n) => n.nodeName === 'LABEL').map((n) => ({ text: n.textContent as string, id: props(n).htmlFor as string })),
  };
}

test('the token name box and the level list have the same width as the password boxes', async (t) => {
  const card = await settings(t);
  const widths = (n: any) => card.classes(n).filter((c) => /(^|:)(w|min-w|max-w|basis|flex)-/.test(c));
  assert.deepEqual(widths(card.password()), [], 'the password box takes the full width from the base style');
  assert.deepEqual(widths(card.nameBox()), ['w-full']);
  assert.deepEqual(widths(card.levels()), ['w-full']);
});

test('the token name box and the level list keep their labels', async (t) => {
  const card = await settings(t);
  assert.ok(card.labels().some((l) => l.text === 'Token name' && l.id === 'token-name'));
  assert.equal(card.nameBox().attributes['aria-label'], 'Token name');
  assert.equal(card.levels().attributes['aria-label'], 'What this token may do');
});

test('every field stays at least 44 px tall on a touch screen, and fields are full width by default', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const touch = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.match(touch, /button, select,[^{]*input:where\(:not\(\[type="checkbox"\], \[type="radio"\]\)\) \{ min-height: 44px; \}/);
  assert.match(css, /^input, textarea, select \{[^}]*width: 100%/m);
});
