// Near "Create token" in Settings, one plain line says it is easiest to create the token on the computer that has Claude Code.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';
import { assertBefore } from './text-order.ts';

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

const LINE = 'Easiest on the computer that has Claude Code: open your planner there and create the token.';

async function settings(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url, 'http://planner').pathname;
    const answer = (value: unknown) => new Response(JSON.stringify(value));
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
  return box;
}

test('Settings says to create the token on the computer that has Claude Code', async (t) => {
  const box = await settings(t);
  const lines = box.all().filter((n: any) => n.nodeName === 'P' && n.textContent === LINE);
  assert.equal(lines.length, 1, 'the line is on screen once, as its own paragraph');
});

test('the line sits in the Claude Code access box, before the Create token button', async (t) => {
  const box = await settings(t);
  const line = box.all().find((n: any) => n.nodeName === 'P' && n.textContent === LINE);
  assert.ok(line, 'the line is on screen');
  let card = line.parentNode;
  while (card && !card.all().some((n: any) => n.nodeName === 'FORM')) card = card.parentNode;
  assert.ok(card, 'the line shares a box with the token form');
  const text = card.textContent as string;
  assertBefore(text, 'Claude Code access', LINE);
  assertBefore(text, LINE, 'Create token');
  assert.ok(!/\bphone\b/i.test(LINE), 'it stays plain, with no talk of devices to tell apart');
});

test('the line is text only: it adds no button, link or box', async (t) => {
  const box = await settings(t);
  const line = box.all().find((n: any) => n.nodeName === 'P' && n.textContent === LINE);
  assert.deepEqual(line.all().filter((n: any) => n.nodeType === 1), []);
});
