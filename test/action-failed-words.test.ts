// A comment that is not added, or a status that is not changed, says so on screen and says what to do next.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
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
page.querySelectorAll = () => [];
(FakeNode.prototype as any).scrollIntoView = () => {}; // the comment box brings its message into view
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

type Mode = 'lost' | 'refused' | 'gone';

/** Draws a screen against a faked planner that fails every change in the way `mode` says. */
async function draw(t: TestContext, screen: ReactElement, mode: Mode) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    if (!init.method || init.method === 'GET') return new Response('[]');
    if (mode === 'lost') throw new TypeError('fetch failed');
    if (mode === 'refused') return new Response(JSON.stringify({ error: 'This token may not do that. Ask the owner' }), { status: 403 });
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(screen));
  await settle();
  const all = (): any[] => box.all();
  return {
    settle,
    named: (name: string) => all().filter((n) => n.nodeName === name),
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
  };
}

const why: Record<Mode, string> = {
  lost: 'Check your connection and try again.',
  refused: 'This token may not do that. Ask the owner.',
  gone: 'It is not there any more. If it was deleted, you can bring it back from the Trash.',
};

for (const mode of ['lost', 'refused', 'gone'] as const) {
  test(`a comment that is not added says so and stays in the box (${mode})`, async (t) => {
    const { Comments } = await import('../web/src/comments.tsx' as string);
    const screen = await draw(t, createElement(Comments, { entityId: 'f1' }), mode);
    const box = () => screen.named('TEXTAREA')[0];
    await act(async () => { box().value = 'Second thought'; props(box()).onChange({ target: box() }); });
    await act(async () => { props(screen.named('BUTTON').find((n) => n.textContent === 'Add comment')).onClick({}); });
    await screen.settle();
    assert.deepEqual(screen.alerts(), [`Your comment was not added. ${why[mode]}`]);
    assert.equal(box().value, 'Second thought');
  });

  test(`a status that is not changed says so (${mode})`, async (t) => {
    const { StatusControl } = await import('../web/src/status.tsx' as string);
    const entity = { id: 'f1', kind: 'feature', title: 'Login', status: 'Idea', approved: { name: 'Login' } };
    const screen = await draw(t, createElement(StatusControl, { entity, onChanged: () => assert.fail('nothing changed') }), mode);
    await act(async () => { await props(screen.named('SELECT')[0]).onChange({ target: { value: 'Testing' } }); });
    await screen.settle();
    assert.deepEqual(screen.alerts(), [`The status of “Login” was not changed. ${why[mode]}`]);
  });
}
