// "Keep as a draft feature" saves one draft however fast it is pressed, and a failed save can be tried again.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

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
const { Assistant } = await import(assistantFile);

const KEEP = 'Keep as a draft feature';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/**
 * Draws the assistant with one answer already on screen, proposing a feature "Bench".
 * Every save waits in `held` until the test answers it.
 */
async function screen(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const project = { id: 'p1', title: 'Garden' };
  const proposal = { kind: 'feature', data: { name: 'Bench', description: 'A seat by the pond' }, part_id: '', user_said: 'seats', unclear_fields: [], open_questions: [], my_suggestions: [] };
  const server = { saves: 0, held: [] as ((how?: 'fails') => void)[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    const method = init?.method ?? 'GET';
    if (path.endsWith('/ai/status')) return json({ enabled: true });
    if (path.endsWith('/ai/chat') && method === 'POST') return json({ reply: 'Reply 1', proposals: [proposal], user_id: 'u1', reply_id: 'r1' });
    if (path.endsWith('/ai/accept-feature')) {
      server.saves++;
      const how = await new Promise<'fails' | undefined>((answer) => { server.held.push(answer); });
      return how === 'fails' ? json({ error: 'The planner could not save this.' }, 500) : json({ id: `draft-${server.saves}` }, 201);
    }
    return json([]);
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise<void>((done) => setImmediate(done)));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Assistant) }))))));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const button = (name: string): any => {
    const found = all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
    assert.ok(found, `no button "${name}" on screen`);
    return found;
  };
  const off = (name: string) => 'disabled' in button(name).attributes;
  await act(async () => { props(all().find((n) => n.nodeName === 'TEXTAREA')).onChange({ target: { value: 'seats' } }); });
  await act(async () => { props(all().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }); });
  await settle();
  assert.ok(box.textContent.includes('Bench'), box.textContent);
  /** Answers the oldest save still waiting. */
  const answer = async (how?: 'fails') => {
    const next = server.held.shift();
    assert.ok(next, 'no save is waiting for an answer');
    await act(async () => { next(how); });
    await settle();
  };
  return { server, button, off, props, answer, settle, text: () => box.textContent as string, alert: () => all().find((n) => n.attributes.role === 'alert')?.textContent as string | undefined };
}

test('keep draft once: two quick presses send one request, and the button says it is saving', async (t) => {
  const s = await screen(t);
  const keep = s.props(s.button(KEEP));
  await act(async () => { keep.onClick(); keep.onClick(); });
  await s.settle();
  assert.equal(s.server.saves, 1);
  assert.ok(s.off('Saving…'));
  assert.ok(s.off('Dismiss'));
  // A press on the button as drawn now does nothing either.
  await act(async () => { s.props(s.button('Saving…')).onClick(); });
  await s.settle();
  assert.equal(s.server.saves, 1);
  await s.answer();
  assert.equal(s.server.saves, 1);
  assert.match(s.text(), /Saved as a draft\./);
  assert.ok(!s.text().includes(KEEP) && !s.text().includes('Saving…'));
  assert.equal(s.alert(), undefined);
});

test('keep draft once: a failed save shows the message and can be tried again', async (t) => {
  const s = await screen(t);
  await act(async () => { s.props(s.button(KEEP)).onClick(); });
  await s.settle();
  await s.answer('fails');
  assert.equal(s.server.saves, 1);
  assert.match(s.alert() ?? '', /The planner could not save this\./);
  assert.ok(!s.text().includes('Saved as a draft.'));
  assert.ok(!s.off(KEEP));
  assert.ok(!s.off('Dismiss'));

  const keep = s.props(s.button(KEEP));
  await act(async () => { keep.onClick(); keep.onClick(); });
  await s.settle();
  assert.equal(s.server.saves, 2);
  assert.equal(s.alert(), undefined, 'the old message goes away while a new try runs');
  await s.answer();
  assert.match(s.text(), /Saved as a draft\./);
  assert.equal(s.server.saves, 2);
  assert.equal(s.alert(), undefined);
});
