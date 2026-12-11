// "Needs you" must never approve text the owner did not see: a draft changed after it was listed is skipped. Through
// the API, and on the screen drawn into a fake page against a real server.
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

const CHANGED = 'was changed somewhere else after it was shown to you. Read the newer text, then press Approve again';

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
  const draft = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name, description: `First text of ${name}` } });
  const a = draft('Draft A'); const b = draft('Draft B');
  /** Claude Code changes A without the screen knowing. */
  const change = (description = 'Text nobody has read') => store.update(a.id, { data: { description } });
  const approveMany = async (body: unknown) => {
    const res = await request(`/api/projects/${project.id}/approve-many`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  return { store, project, a, b, change, request, approveMany };
}

test('API: a changed draft is skipped and stays unapproved, and the unchanged one in the same call is approved', async () => {
  const p = await planner();
  p.change();
  const r = await p.approveMany({ ids: [p.a.id, p.b.id], if_updated_at: { [p.a.id]: p.a.updated_at, [p.b.id]: p.b.updated_at } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { approved: 1, ids: [p.b.id], skipped: [{ id: p.a.id, title: 'Draft A', reason: CHANGED }] });
  assert.equal(p.store.get(p.a.id).approved, null);
  assert.ok(p.store.get(p.b.id).approved);
});

test('API: without if_updated_at, or for an id it does not list, approving works as before', async () => {
  const p = await planner();
  p.change();
  assert.deepEqual((await p.approveMany({ ids: [p.a.id] })).json.ids, [p.a.id]);
  assert.deepEqual((await p.approveMany({ ids: [p.b.id], if_updated_at: {} })).json.ids, [p.b.id]);
});

test('API: if_updated_at that is not an object of text values is refused in plain words and nothing is approved', async () => {
  const p = await planner();
  for (const seen of [null, 'now', 5, true, [], [p.a.updated_at], { [p.a.id]: 5 }, { [p.a.id]: null }, { [p.a.id]: p.a.updated_at, [p.b.id]: {} }]) {
    const r = await p.approveMany({ ids: [p.a.id, p.b.id], if_updated_at: seen });
    assert.equal(r.status, 400, JSON.stringify(seen));
    assert.equal(r.json.error, 'Send "if_updated_at" as a list of ids, each with the version you read written as text. Nothing was approved.');
  }
  assert.equal(p.store.get(p.a.id).approved, null);
  assert.equal(p.store.get(p.b.id).approved, null);
});

test('the list gives each draft its version, and the questions to decide none', async () => {
  const p = await planner();
  p.store.create({ kind: 'decision', project_id: p.project.id, data: { name: 'Which door?' } });
  const att = p.store.attention(p.project.id) as any;
  assert.equal(att.drafts.find((d: any) => d.id === p.a.id).updated_at, p.a.updated_at);
  assert.equal(att.decide.length, 1);
  assert.ok(!('updated_at' in att.decide[0]));
});

/** Draws "Needs you" with the drafts "Draft A" and "Draft B". With `server.details` off, reading one draft fails. */
async function screen(t: TestContext) {
  // Messages close themselves after some seconds; the test must not wait for that.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  const server = { details: true };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!server.details && url.startsWith('/api/entities/')) throw new TypeError('fetch failed');
    return p.request(url, init);
  }) as typeof fetch;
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
    ...p, server, press,
    /** Presses a draft's name, which opens and closes it. */
    toggle: async (name: string) => {
      const button = find(`row ${name}`, (n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
      await act(async () => { props(button).onClick(); });
      await settle();
    },
    tick: (name: string) => act(async () => props(find(`tick box for ${name}`, (n) => n.attributes['aria-label'] === `Select ${name}`)).onChange()),
    text: (): string => box.textContent,
    approved: (id: string) => p.store.get(id).approved?.description ?? null,
  };
}

test('screen: the row button refuses a draft changed after it was listed, then approves it on the next press', async (t) => {
  const s = await screen(t);
  s.change();
  await s.press('Approve Draft A');
  assert.ok(s.text().includes(`Not approved: Draft A (${CHANGED})`), s.text());
  assert.equal(s.approved(s.a.id), null);
  await s.press('Approve Draft A');
  assert.equal(s.approved(s.a.id), 'Text nobody has read');
  assert.ok(!s.text().includes('Not approved: Draft A'), s.text());
});

test('screen: Approve selected skips only the changed draft, then approves it on the next press', async (t) => {
  const s = await screen(t);
  await s.tick('Draft A');
  await s.tick('Draft B');
  s.change();
  await s.press('Approve selected');
  await s.press('Yes, approve 2');
  assert.ok(s.text().includes(`Approved 1. Not approved: Draft A (${CHANGED})`), s.text());
  assert.equal(s.approved(s.a.id), null);
  assert.equal(s.approved(s.b.id), 'First text of Draft B');
  await s.tick('Draft A');
  await s.press('Approve selected');
  await s.press('Yes, approve 1');
  assert.equal(s.approved(s.a.id), 'Text nobody has read');
});

for (const open of [true, false]) {
  test(`screen: after a refusal, ${open ? 'an open draft shows' : 'opening the draft again shows'} the new text and not the old`, async (t) => {
    const s = await screen(t);
    await s.toggle('Draft A');
    if (!open) await s.toggle('Draft A');
    s.change();
    // Even when it cannot be read again, the old text is not brought back.
    s.server.details = false;
    await s.press('Approve Draft A');
    if (!open) await s.toggle('Draft A');
    assert.ok(!s.text().includes('First text of Draft A'), s.text());
    s.server.details = true;
    if (open) await s.press('Try again');
    else { await s.toggle('Draft A'); await s.toggle('Draft A'); }
    assert.match(s.text(), /Description: Text nobody has read/);
    await s.press('Approve Draft A');
    assert.equal(s.approved(s.a.id), 'Text nobody has read');
  });
}

test('screen: a list that reloads while the question is open does not approve the newer text', async (t) => {
  const s = await screen(t);
  await s.tick('Draft A');
  await s.press('Approve selected');
  s.change();
  // Approving another row from here reloads the list under the question.
  await s.press('Approve Draft B');
  await s.press('Yes, approve 1');
  assert.equal(s.approved(s.a.id), null);
  assert.ok(s.text().includes(`Not approved: Draft A (${CHANGED})`), s.text());
});

test('screen: old details left under a newer row are not approved', async (t) => {
  const s = await screen(t);
  await s.toggle('Draft A');
  s.change();
  s.server.details = false;
  // The list reloads, but the open draft cannot be read again and keeps its old text.
  await s.press('Approve Draft B');
  assert.ok(s.text().includes('Description: First text of Draft A'), s.text());
  await s.press('Approve Draft A');
  assert.equal(s.approved(s.a.id), null);
  assert.ok(s.text().includes(`Not approved: Draft A (${CHANGED})`), s.text());
});
