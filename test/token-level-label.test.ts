// The closed level list can cut a long level mid-word on a phone, so the whole text of the chosen
// level is also written under the list, and "Full" still says it covers the password and tokens.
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
  await act(async () => { root.render(createElement(SettingsPage)); });
  await act(async () => { t.mock.timers.tick(100); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const levels = () => { const n = all().find((x) => x.nodeName === 'SELECT' && x.options.some((o: any) => props(o).value === 'full')); assert.ok(n, 'the level list is not on screen'); return n; };
  return {
    optionLabel: (scope: string) => props(levels().options.find((o: any) => props(o).value === scope)).children as string,
    chosen: () => { const n = all().find((x) => x.attributes.id === 'token-level-chosen'); assert.ok(n, 'the chosen level is not written under the list'); return n.textContent as string; },
    choose: (scope: string) => act(async () => props(levels()).onChange({ target: { value: scope } })),
  };
}

test('under the list, the chosen level is written out in full, and follows the choice', async (t) => {
  const s = await settings(t);
  assert.equal(s.chosen(), `Chosen level: ${s.optionLabel('drafts')}`);
  for (const scope of ['manager', 'admin', 'full']) {
    await s.choose(scope);
    assert.equal(s.chosen(), `Chosen level: ${s.optionLabel(scope)}`, scope);
  }
});

test('"Full" still says it covers the password and tokens', async (t) => {
  const s = await settings(t);
  await s.choose('full');
  assert.match(s.chosen(), /Full: everything, including password and tokens/);
  assert.match(s.optionLabel('full'), /password and tokens/);
});
