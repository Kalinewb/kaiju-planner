// The question before approving mentions an earlier approved version only when there is one: not the first time a
// record is approved, and yes the second. Asked on the edit form and on the read page, drawn into a fake page on a
// real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ComponentType } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const EntityEditor: ComponentType<Record<string, unknown>> = (await load('../web/src/EntityEditor.tsx')).EntityEditor;
const ReadView: ComponentType<Record<string, unknown>> = (await load('../web/src/read-view.tsx')).ReadView;

const ALWAYS = 'Approving means you confirm the text above is correct. Only approved information is used as instructions for Claude Code.';
const EARLIER = 'Your earlier approved version is kept in the history.';

/** The question that opens when Approve is pressed on a feature that was approved `times` times before. */
async function question(t: TestContext, which: 'form' | 'read page', times: number) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login', description: 'People sign in with a password.' } });
  for (let i = 0; i < times; i++) {
    store.approve(feature.id);
    store.update(feature.id, { data: { description: `Edit number ${i + 1}` } });
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => app.request(url, { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const entity = store.get(feature.id);
  const screen = which === 'form'
    ? createElement(EntityEditor, { entity, kind: 'feature', projectId: project.id, onSaved() {} })
    : createElement(ReadView, { entity, openIssues: 0, onChanged() {} });
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: screen }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = screenSettler(box);
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  const button = box.all().find((n: any) => n.nodeName === 'BUTTON' && /^Approve/.test(n.textContent));
  assert.ok(button, `no Approve button on screen: ${box.textContent}`);
  await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
  await settle();
  assert.ok(dialog(), 'the question did not open');
  return { button: button.textContent as string, text: dialog().textContent as string };
}

for (const which of ['form', 'read page'] as const) {
  test(`${which}: the first approval does not mention an earlier approved version`, async (t) => {
    const asked = await question(t, which, 0);
    assert.equal(asked.button, 'Approve');
    assert.ok(asked.text.includes(ALWAYS), asked.text);
    assert.ok(!/earlier/i.test(asked.text), asked.text);
  });

  test(`${which}: a second approval says the earlier approved version is kept in the history`, async (t) => {
    const asked = await question(t, which, 1);
    assert.equal(asked.button, 'Approve these changes');
    assert.ok(asked.text.includes(ALWAYS), asked.text);
    assert.ok(asked.text.includes(EARLIER), asked.text);
  });
}
