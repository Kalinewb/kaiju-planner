// A file import leaves out a relationship whose type is missing, not text or not known, says so in plain words and
// imports the rest. A relationship already saved with an unknown type reads as an ordinary link, and nothing stored is rewritten.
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
import { relationWords, linkVerb } from '../web/src/relationship-words.ts';
import { importDone } from '../web/src/import-message.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(FakeNode.prototype, { scrollIntoView() {} });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const planningFile: string = '../web/src/planning.tsx';
const { Dependencies } = await import(planningFile);

const AT = '2026-01-01T00:00:00.000Z';
const entity = (id: string, kind: string, project_id: string | null, name: string) =>
  ({ id, kind, project_id, status: '', title: name, data: { name }, prov: {}, flags: {}, approved: null, created_at: AT, updated_at: AT });
const edge = (type: unknown, from_id = 'a', to_id = 'b') => ({ project_id: 'p', from_id, to_id, type, confirmed: true, source: 'user', note: '', created_at: AT });
const fileWith = (links: unknown[]) => ({
  format: 'kaiju-planner-export', version: 1,
  entities: [entity('p', 'project', null, 'Shop'), entity('a', 'feature', 'p', 'Payment'), entity('b', 'feature', 'p', 'Basket'), entity('c', 'feature', 'p', 'Coupons')],
  links,
});
const newStore = () => new Store(openDb(':memory:'));
const BAD_TYPES: [string, unknown][] = [['made-up text', 'banana'], ['empty text', ''], ['missing', undefined], ['null', null], ['a number', 5], ['a list', ['related']], ['an object', {}], ['a name on Object', 'constructor'], ['__proto__', '__proto__']];

test('a relationship with an unknown or non-text type is left out with a plain warning, and the rest imports (owner)', () => {
  for (const [what, type] of BAD_TYPES) {
    const store = newStore();
    const r = store.import(fileWith([edge('depends_on', 'a', 'b'), edge(type, 'b', 'c'), edge('related', 'a', 'c')]));
    const links = store.links(r.projects[0]);
    assert.equal(links.length, 2, what);
    assert.deepEqual(links.map((l) => l.type).sort(), ['depends_on', 'related'], what);
    assert.equal(r.imported, 4, `${what}: every record is still imported`);
    assert.equal(r.skipped, 1, what);
    assert.equal(r.warnings.length, 1, what);
    const w = r.warnings[0];
    assert.match(w, /^The relationship between "Basket" and "Coupons" was left out because /, what);
    assert.match(w, /Everything else was imported\. If you still need it, add it again on the Dependencies page\.$/, what);
    assert.doesNotMatch(w, /undefined|\[object|Error|SQLITE/, what);
    if (typeof type === 'string' && type) assert.ok(w.includes(`("${type}") is not one this planner knows`), what);
    else assert.ok(w.includes('it has no type, or its type is not text'), what);
  }
});

test('a token import leaves it out the same way, and the relationships it keeps stay unconfirmed', () => {
  const store = newStore();
  const r = store.import(fileWith([edge('banana'), edge('related', 'a', 'c')]), { actor: 'Claude Code (bot)', via: 'bot (drafts token)' });
  const links = store.links(r.projects[0]);
  assert.equal(links.length, 1);
  assert.equal(links[0].confirmed, false);
  assert.equal(r.warnings.length, 1);
});

test('the roadmap type phase_feature and a file with only good types import with no warning', () => {
  const store = newStore();
  const r = store.import(fileWith([edge('depends_on'), edge('related', 'a', 'c'), edge('phase_feature', 'c', 'a')]));
  assert.equal(store.links(r.projects[0]).length, 3);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.skipped, 0);
});

test('a long made-up type or name is cut in the warning, and many left-out relationships are listed at most five times', () => {
  const store = newStore();
  const long = 'x'.repeat(500);
  const r = store.import(fileWith(Array.from({ length: 8 }, (_, i) => edge(i === 0 ? long : `kind${i}`))));
  assert.equal(store.links(r.projects[0]).length, 0);
  assert.equal(r.warnings.length, 6);
  assert.ok(r.warnings[0].length < 300 && r.warnings[0].includes('…'), r.warnings[0]);
  assert.match(r.warnings[5], /^3 more relationships were left out for the same reason\. Everything else was imported\.$/);
});

test('over the web, the answer carries the warning and nothing is lost for the owner', async () => {
  const store = newStore(); const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const h = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const cookie = (await app.request('/api/auth/login', { method: 'POST', headers: h, body: JSON.stringify({ password: 'correct horse battery' }) })).headers.get('set-cookie')!.split(';')[0];
  const res = await app.request('/api/import', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify(fileWith([edge('banana'), edge('related', 'a', 'c')])) });
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.equal(body.warnings.length, 1);
  assert.match(body.warnings[0], /"Payment" and "Basket" was left out/);
  assert.equal(store.links(body.projects[0]).length, 1);
});

test('Settings says what was left out after the normal message', () => {
  const said = importDone({ imported: 4, projects: ['x'], warnings: ['The relationship between "A" and "B" was left out because it has no type, or its type is not text. Everything else was imported.'] });
  assert.match(said, /^Imported 4 records as 1 new project\. Safety copy kept on the server\. The relationship between "A" and "B" was left out/);
  assert.equal(importDone({ imported: 1, projects: ['x'] }), 'Imported 1 record as 1 new project. Safety copy kept on the server.');
  assert.equal(importDone({ imported: 1, projects: ['x'], warnings: [] }), 'Imported 1 record as 1 new project. Safety copy kept on the server.');
});

test('an unknown type reads as an ordinary link, never as "undefined"', () => {
  for (const type of ['banana', '', 'constructor', 'toString', '__proto__']) {
    assert.equal(linkVerb(type), 'is connected to', type);
    assert.deepEqual(relationWords(type, 'out'), { before: 'This feature is connected to', after: '' }, type);
    assert.deepEqual(relationWords(type, 'in'), { before: '', after: 'is connected to this feature' }, type);
  }
  assert.equal(linkVerb('depends_on'), 'needs');
  assert.equal(linkVerb('related'), 'is related to');
});

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
async function showDependencies(t: TestContext, store: Store, project: any) {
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
  for (let i = 0; i < 200 && !box.all().some((n) => n.attributes['aria-label'] === 'First feature'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return box;
}

test('the Dependencies page shows a saved unknown type as an ordinary link and does not rewrite it', async (t) => {
  const store = newStore();
  const project = store.create({ kind: 'project', data: { name: 'Shop' } });
  const payment = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Payment' } });
  const basket = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Basket' } });
  // Saved before the type check existed: written straight into the table.
  store.db.prepare('INSERT INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('old-link', project.id, payment.id, basket.id, 'banana', 1, 'user', '', AT);
  const before = store.db.prepare('SELECT * FROM links').all();
  const box = await showDependencies(t, store, project);
  const text = box.textContent;
  assert.ok(text.includes('"Payment" is connected to "Basket"'), text);
  assert.doesNotMatch(text, /undefined/);
  assert.deepEqual(store.db.prepare('SELECT * FROM links').all(), before, 'the stored type is not rewritten');
});
