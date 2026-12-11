// What the record form's main button says while it is sent. The real form is drawn by React into just enough of a
// page, and the planner's answer is held back until the test releases it.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import type { Entity } from '../shared/schema.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what this form also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');

const saved = { id: 'f1', kind: 'feature', project_id: 'p1', title: 'Login', data: { name: 'Login' }, flags: {}, prov: {}, approved: null, approved_at: null, updated_at: '2026-01-01T00:00:00.000Z' } as unknown as Entity;

/** The form, open on `entity` (or empty, for a new record). Saves and creates wait in `held` until answered. */
async function form(t: TestContext, entity?: Entity) {
  const held: ((answer: Response) => void)[] = [];
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') return new Response(JSON.stringify(String(url).includes('/comments') ? [] : {}));
    sent.push(method);
    return new Promise<Response>((answer) => held.push(answer));
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const { createRoot } = await import('react-dom/client');
  const element = createElement(EntityEditor, { entity, kind: 'feature', projectId: 'p1', initial: { name: 'Login' }, onSaved: () => {} });
  const router = createMemoryRouter([{ path: '/', element }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (): any => box.all().find((n: any) => n.nodeName === 'BUTTON' && props(n).type === 'submit');
  return {
    sent,
    label: () => button().textContent as string,
    disabled: () => !!props(button()).disabled,
    /** Like a browser: a greyed-out submit button sends nothing. */
    async press() {
      if (props(button()).disabled) return;
      const page: any = box.all().find((n: any) => n.nodeName === 'FORM');
      await act(async () => { props(page).onSubmit({ preventDefault() {} }); });
      await settle();
    },
    async release(status: number, body: unknown) {
      held.shift()!(new Response(JSON.stringify(body), { status }));
      await settle();
    },
  };
}

for (const [what, entity, idle, busy, method] of [
  ['a saved record', saved, 'Save', 'Saving…', 'PATCH'],
  ['a new record', undefined, 'Create', 'Creating…', 'POST'],
] as const) {
  for (const [end, status] of [['works', 200], ['fails', 400]] as const) {
    test(`${what}: the button reads '${busy}' until the request ${end}`, async (t) => {
      const view = await form(t, entity);
      assert.equal(view.label(), idle);
      await view.press();
      assert.equal(view.label(), busy);
      assert.ok(view.disabled());
      await view.press();
      assert.deepEqual(view.sent, [method], 'a second press sends nothing');
      await view.release(status, status === 200 ? saved : { error: 'No.' });
      assert.equal(view.label(), idle);
      assert.ok(!view.disabled());
    });
  }
}
