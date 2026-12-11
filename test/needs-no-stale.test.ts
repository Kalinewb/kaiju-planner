// "✕ No" and "Say no to selected" on Needs you must never act on text the owner did not see: a draft changed after it
// was listed is not rejected, trashed or turned down. Through the API, and on the screen against a real server.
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
import { FakeNode } from './fake-page.ts';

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
const { NeedsYou } = await load('../web/src/needs.tsx');

const REFUSED = 'This was changed somewhere else after it was shown to you, so nothing was changed. Read the newer text, then try again.';
const SAID = 'was changed somewhere else after it was shown to you. Read the newer text, then press ✕ No again';

/** One draft of each way to say no: a feature (Rejected), a component (Trash) and an edit to an approved component. */
async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const request = async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const add = (kind: string, name: string) => store.create({ kind, project_id: project.id, data: { name, description: `First text of ${name}` } });
  const feature = add('feature', 'Lamp'); const part = add('part', 'Shed'); const edit = add('part', 'Pond');
  store.approve(edit.id);
  const edited = store.update(edit.id, { data: { description: 'Edit of Pond' } });
  /** Claude Code changes a record without the screen knowing. A pause keeps the new version's time different. */
  const change = async (id: string) => { await new Promise((done) => realSetTimeout(done, 5)); return store.update(id, { data: { description: 'Text nobody has read' } }); };
  const send = async (method: string, url: string, body?: unknown) => {
    const res = await request(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  /** The three ways of saying no, as the screen sends them. */
  const ways = [
    { name: 'reject', item: feature, send: (v?: string) => send('POST', `/api/entities/${feature.id}/status`, { status: 'Rejected', if_updated_at: v }) },
    { name: 'trash', item: part, send: (v?: string) => send('DELETE', `/api/entities/${part.id}`, v === undefined ? undefined : { if_updated_at: v }) },
    { name: 'turned-down edit', item: edited, send: (v?: string) => send('POST', `/api/entities/${edit.id}/turn-down-edit`, { if_updated_at: v }) },
  ];
  /** Whether the record is still waiting, untouched by any No. */
  const untouched = (id: string) => {
    if (store.trash(project.id).some((x: any) => x.entity_id === id)) return false;
    const e = store.get(id);
    return e.status !== 'Rejected' && e.data.description === 'Text nobody has read' && !store.turnedDown(id).length;
  };
  return { store, project, feature, part, edit, ways, change, request, untouched };
}
const realSetTimeout = globalThis.setTimeout;

test('API: a record changed since it was read is refused with the newer record, and nothing happens to it', async () => {
  const p = await planner();
  for (const way of p.ways) {
    const newer = await p.change(way.item.id);
    const r = await way.send(way.item.updated_at);
    assert.equal(r.status, 409, way.name);
    assert.equal(r.json.error, REFUSED, way.name);
    assert.equal(r.json.changed, true);
    assert.equal(r.json.entity.data.description, 'Text nobody has read');
    assert.ok(p.untouched(way.item.id), way.name);
    assert.equal((await way.send(newer.updated_at)).status, 200, way.name);
  }
  assert.equal(p.store.trash(p.project.id).length, 1);
});

test('API: without if_updated_at, saying no works as before', async () => {
  const p = await planner();
  for (const way of p.ways) {
    await p.change(way.item.id);
    assert.equal((await way.send()).status, 200, way.name);
  }
});

/** Draws "Needs you" with the drafts "Lamp", "Shed" and the edited "Pond". */
async function screen(t: TestContext) {
  // Messages close themselves after some seconds; the test must not wait for that.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => p.request(url, init)) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  // Lets requests be answered, and runs the short wait api.ts has before every list reloads.
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise<void>((done) => setImmediate(done)); t.mock.timers.tick(100); });
  };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project: p.project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: string, match: (n: any) => boolean) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && match(n));
    assert.ok(found, `no ${what} on screen: ${box.textContent}`);
    return found;
  };
  const press = async (name: string) => {
    const button = find(`button "${name}"`, (n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
    assert.ok(!('disabled' in button.attributes), `the button "${name}" is greyed out`);
    await act(async () => { props(button).onClick(); });
    await settle();
  };
  return {
    ...p, press,
    tick: (name: string) => act(async () => props(find(`tick box for ${name}`, (n) => n.attributes['aria-label'] === `Select ${name}`)).onChange()),
    text: (): string => box.textContent,
  };
}

for (const [name, key] of [['Lamp', 'feature'], ['Shed', 'part'], ['Pond', 'edit']] as const) {
  test(`screen: the row No leaves a changed "${name}" alone, shows the new text, and works on the next press`, async (t) => {
    const s = await screen(t);
    const id = s[key].id;
    await s.change(id);
    await s.press(`Say no to ${name}`);
    assert.ok(s.text().includes(`Did not say no to: ${name} (${SAID})`), s.text());
    assert.ok(!s.text().includes('Could not reject'), s.text());
    assert.match(s.text(), /Description: Text nobody has read/);
    assert.ok(s.untouched(id));
    await s.press(`Say no to ${name}`);
    assert.ok(!s.text().includes('Did not say no to'), s.text());
    assert.ok(!s.untouched(id));
    assert.equal(s.store.trash(s.project.id).length, key === 'part' ? 1 : 0);
  });
}

test('screen: Say no to selected leaves only the changed drafts alone and opens them', async (t) => {
  const s = await screen(t);
  for (const name of ['Lamp', 'Shed', 'Pond']) await s.tick(name);
  await s.press('Say no to selected');
  await s.change(s.part.id);
  await s.change(s.edit.id);
  await s.press('Yes, say no to 3');
  assert.equal(s.store.get(s.feature.id).status, 'Rejected');
  assert.ok(s.untouched(s.part.id));
  assert.ok(s.untouched(s.edit.id));
  assert.ok(s.text().includes(`Did not say no to: Shed (${SAID}); Pond (${SAID})`), s.text());
  assert.equal(s.text().split('Description: Text nobody has read').length - 1, 2, s.text());
});

test('screen: a list that reloads while the question is open does not say no to the newer text', async (t) => {
  const s = await screen(t);
  await s.tick('Shed');
  await s.press('Say no to selected');
  await s.change(s.part.id);
  // Approving another row from here reloads the list under the question.
  await s.press('Approve Lamp');
  await s.press('Yes, say no to 1');
  assert.ok(s.untouched(s.part.id));
  assert.ok(s.text().includes(`Did not say no to: Shed (${SAID})`), s.text());
});
