// An unconfirmed relationship has one name, "Possible (not confirmed)", on every screen that shows one,
// and the button that saves one that way says the same. The assistant's draft-feature label is another thing and stays.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { summaryWords } from '../web/src/history-view.ts';
import { ADD_POSSIBLE, POSSIBLE } from '../web/src/relationship-words.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Dependencies } = await import(planningFile);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const source = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('the name and the button wording are the agreed ones', () => {
  assert.equal(POSSIBLE, 'Possible (not confirmed)');
  assert.equal(ADD_POSSIBLE, 'Add as possible (not confirmed)');
});

test('the Dependencies list calls every unconfirmed relationship by one name, whoever suggested it', async (t: TestContext) => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Shop' } });
  const feature = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name } });
  const [a, b, c, d] = ['Payment', 'Basket', 'Coupons', 'Receipts'].map(feature);
  const link = (from: string, to: string, extra: Record<string, unknown>) => store.addLink({ project_id: project.id, from_id: from, to_id: to, type: 'depends_on', ...extra } as any);
  link(a.id, b.id, { confirmed: false, source: 'ai' });
  link(a.id, c.id, { confirmed: false, source: 'user' });
  link(a.id, d.id, { confirmed: true, source: 'user' });
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Dependencies) }))))));
  for (let i = 0; i < 200 && !box.textContent.includes('All relationships'); i++) await wait();
  await wait();

  const badges = box.all().filter((n) => n.nodeName === 'SPAN' && /rounded px-1\.5/.test(n.attributes.class ?? '')).map((n) => n.textContent);
  assert.deepEqual(badges.sort(), ['Confirmed', POSSIBLE, POSSIBLE]);
  assert.doesNotMatch(box.textContent, /AI suggestion/);
  assert.doesNotMatch(box.textContent, /\bPossible(?! \(not confirmed\))/);
  assert.match(box.textContent, /Otherwise it is saved as Possible \(not confirmed\)\./);
});

test('the Roadmap, the feature page and the map use the same name', () => {
  const planning = source('planning.tsx');
  assert.doesNotMatch(planning, /suggested by/);
  assert.match(planning, /\{!l\.confirmed && <span className="ml-2 text-xs text-ai">\{POSSIBLE\}<\/span>\}/, 'a roadmap entry Claude suggested');
  assert.match(planning, />\{ADD_POSSIBLE\}<\/Button>/, 'the button that saves a suggestion');
  assert.match(source('features.tsx'), /\{POSSIBLE\}<\/div>/, 'the feature page list');
  assert.match(source('structure.tsx'), /dashed = \{POSSIBLE\}/, 'the map key');
});

test('no screen file still carries an old name for an unconfirmed relationship', () => {
  for (const file of ['planning.tsx', 'features.tsx', 'structure.tsx', 'history-view.ts']) {
    const text = source(file);
    assert.doesNotMatch(text, /Add as possible(?! \(not)/, file);
    assert.doesNotMatch(text, /'AI suggestion'/, file);
    assert.doesNotMatch(text, /not confirmed<\/span>/, file);
  }
});

test('the history names a possible relationship the same way', () => {
  const link = (summary: string) => summaryWords({ action: 'link', summary });
  assert.equal(link('Possible link: "Search" ↔ "Login" (depends_on)'), `${POSSIBLE}: "Search" needs "Login"`);
  assert.equal(link('Linked: "Search" ↔ "Login" (depends_on)'), 'Linked: "Search" needs "Login"');
});

test('the assistant keeps its own label for a draft feature', () => {
  assert.match(source('assistant.tsx'), />AI suggestion: draft feature</);
});
