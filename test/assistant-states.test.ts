// The Planning Assistant: a conversation that could not load says so, and the send key matches the keyboard.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';
import { sendShortcut } from '../web/src/phone-header.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {} });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const assistantFile: string = '../web/src/assistant.tsx';
const { Assistant, SendHint } = await import(assistantFile);

type Row = { id: string; role: 'user' | 'assistant'; content: string; at: string };

/** Draws the assistant. `history` is what the planner answers: `fails` breaks the read, `wait` holds it back, `rows` fills it. */
async function screen(t: TestContext, history: { fails?: boolean; rows?: Row[] } = {}) {
  const { createRoot } = await import('react-dom/client');
  const planner = { fails: !!history.fails, rows: history.rows ?? [], reads: 0, wait: null as Promise<void> | null };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (url === '/api/ai/status') return new Response(JSON.stringify({ enabled: true, hasKey: true, model: 'test' }));
    if (url.startsWith('/api/ai/chat/')) {
      planner.reads++;
      await planner.wait;
      if (planner.fails) return new Response('{"error":"Something went wrong."}', { status: 500 });
      return new Response(JSON.stringify(planner.rows));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 50)));
  const project = { id: 'p1', kind: 'project', data: { name: 'Garden' } };
  const draw = async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
      createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Assistant) }))))));
    await settle();
  };
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  return {
    planner, settle, draw,
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    button: (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name),
    press: async (n: any) => { await act(async () => { props(n).onClick(); }); await settle(); },
    hasField: () => all().some((n) => n.nodeName === 'TEXTAREA'),
    bubbles: () => all().filter((n) => n.nodeName === 'DIV' && /\bwhitespace-pre-wrap rounded-xl\b/.test(n.attributes.class ?? '')).map((n) => n.textContent),
  };
}

test('assistant: while the conversation loads it says so', async (t) => {
  const s = await screen(t);
  let release!: () => void;
  s.planner.wait = new Promise<void>((r) => { release = r; });
  await s.draw();
  assert.match(s.text(), /Loading the conversation/);
  assert.ok(!s.hasField(), 'no empty chat while it loads');
  assert.ok(!s.text().includes('Try: "I want to add'), 'the empty-chat hint must not show while it loads');
  release();
  await s.settle();
  assert.ok(!s.text().includes('Loading the conversation'));
  assert.ok(s.hasField());
});

test('assistant: a history that fails shows an alert with Try again, not an empty chat, and Try again loads it', async (t) => {
  const s = await screen(t, { fails: true });
  await s.draw();
  const alerts = s.alerts();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].textContent, /Could not load the conversation\. Something went wrong\..*Try again/);
  assert.ok(!s.hasField(), 'no message box on top of a conversation that is not there');
  assert.ok(!s.text().includes('Try: "I want to add'), 'a failed history must not look like an empty conversation');
  const reads = s.planner.reads;
  s.planner.fails = false;
  s.planner.rows = [{ id: 'm1', role: 'user', content: 'Add a pond', at: '2026-01-01T00:00:00Z' }];
  await s.press(s.button('Try again'));
  assert.ok(s.planner.reads > reads, 'Try again reads the history again');
  assert.equal(s.alerts().length, 0);
  assert.deepEqual(s.bubbles(), ['Add a pond']);
  assert.ok(s.hasField());
});

test('assistant: an empty history that loaded still works', async (t) => {
  const s = await screen(t);
  await s.draw();
  assert.equal(s.alerts().length, 0);
  assert.match(s.text(), /Try: "I want to add a notification system\."/);
  assert.ok(s.hasField());
  assert.ok(!s.text().includes('Loading the conversation'));
});

test('assistant: the send hint names Command on Apple keyboards and Ctrl elsewhere, and is hidden on touch screens', async () => {
  assert.equal(sendShortcut('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), '⌘ Enter');
  assert.equal(sendShortcut('iPad', ''), '⌘ Enter');
  assert.equal(sendShortcut('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), '⌘ Enter');
  assert.equal(sendShortcut('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Ctrl+Enter');
  assert.equal(sendShortcut('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)'), 'Ctrl+Enter');
  const { createRoot } = await import('react-dom/client');
  for (const [shortcut, words] of [['⌘ Enter', '⌘ Enter sends.'], ['Ctrl+Enter', 'Ctrl+Enter sends.']] as const) {
    const box = page.createElement('div');
    const root = createRoot(box);
    await act(async () => root.render(createElement(SendHint, { shortcut })));
    const hint = box.all().find((n: any) => n.nodeName === 'P');
    assert.equal(hint.textContent, words);
    assert.match(hint.attributes.class, /pointer-coarse:hidden/);
    assert.match(hint.attributes.class, /max-sm:hidden/);
    await act(async () => root.unmount());
  }
});
