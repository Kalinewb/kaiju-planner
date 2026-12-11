// Approved text becomes Claude Code's instructions, so Approve must never approve text the owner did not see. Through
// the API, and on the edit form and the read page drawn into a fake page against a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ReadView } = await load('../web/src/read-view.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

const SEEN = 'People sign in with a password.';
const UNSEEN = 'Anyone may sign in without a password.';
const STALE = 'This was changed somewhere else after it was shown to you, so nothing was approved. Read the newer text, then press Approve again.';

async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login', description: SEEN } });
  /** Claude Code, or another tab, changes the record without this screen knowing. */
  const change = (data: Record<string, string> = { description: UNSEEN }) => store.update(feature.id, { data });
  const request = async (url: string, init: RequestInit = {}) => app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  return { store, project, feature, change, request };
}
type Planner = Awaited<ReturnType<typeof planner>>;

const approve = (p: Planner, body?: unknown) => p.request(`/api/entities/${p.feature.id}/approve`,
  { method: 'POST', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
const history = (p: Planner) => p.store.db.prepare('SELECT * FROM history ORDER BY rowid').all();

test('API: a version that has since changed is refused with the record, and nothing is written', async () => {
  const p = await planner();
  p.store.approve(p.feature.id); // so a new approval would also write a revision
  const shown = p.change({ description: 'First edit' });
  const now = p.change();
  const before = { record: p.store.get(p.feature.id), revisions: p.store.revisions(p.feature.id), history: history(p) };
  for (const stale of [shown.updated_at, '', null]) {
    const res = await approve(p, { if_updated_at: stale });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: STALE, changed: true, entity: now });
  }
  assert.deepEqual({ record: p.store.get(p.feature.id), revisions: p.store.revisions(p.feature.id), history: history(p) }, before);
});

for (const [how, body] of [['the current version', (e: Entity) => ({ if_updated_at: e.updated_at })], ['no body', () => undefined], ['an empty body', () => ({})]] as const) {
  test(`API: approving with ${how} approves`, async () => {
    const p = await planner();
    const res = await approve(p, body(p.change()));
    assert.equal(res.status, 200);
    assert.equal((await res.json() as Entity).approved?.description, UNSEEN);
  });
}

/** Draws the edit form or the read page, given the record as it was when the screen opened. */
async function screen(t: TestContext, which: 'form' | 'read page') {
  const p = await planner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => p.request(url, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const saved: Entity[] = [];

  function Page() {
    const [entity, setEntity] = useState(() => p.store.get(p.feature.id));
    return createElement('div', null, createElement(ToastHost), which === 'form'
      // Like a panel that closes once told of a save: only what `onSaved` is called with is noted.
      ? createElement(EntityEditor, { entity, kind: 'feature', projectId: p.project.id, onSaved: (e: Entity) => saved.push(e) })
      : createElement(ReadView, { entity, openIssues: 0, onChanged: (e: Entity) => { saved.push(e); setEntity(e); } }));
  }
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(Page) }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const dialog = (): any => box.all().filter((n: any) => n.attributes.role === 'dialog' && n.attributes['aria-modal'] === 'true').at(-1);
  const field = (key: string) => props(box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`));
  const press = async (name: string) => {
    const button = (dialog() ?? box).all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
    assert.ok(button, `no button "${name}" on screen: ${box.textContent}`);
    assert.ok(!props(button).disabled, `the button "${name}" is greyed out`);
    await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
    await settle();
  };
  /** What the Save button does: it sends the form. */
  const save = async () => {
    await act(async () => props(box.all().find((n: any) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }));
    await settle();
  };
  return {
    ...p, saved, press, save,
    approveIt: async () => { await press('Approve'); await press('Yes, approve'); },
    /** The description as it is on screen. */
    shown: (): string => (which === 'form' ? field('description').value : box.textContent),
    type: (key: string, value: string) => act(async () => field(key).onChange({ target: { value } })),
    alerts: (): string[] => box.all().filter((n: any) => n.attributes.role === 'alert').map((n: any) => n.textContent),
    record: () => p.store.get(p.feature.id),
  };
}

for (const which of ['form', 'read page'] as const) {
  test(`${which}: a change made after it was drawn is shown, not approved, and a second Approve approves it`, async (t) => {
    const s = await screen(t, which);
    s.change();
    await s.approveIt();
    assert.deepEqual(s.alerts(), [STALE]);
    assert.match(s.shown(), new RegExp(UNSEEN));
    assert.equal(s.record().approved, null);
    // The form stays open (nothing is told of a save); the read page is handed the newer record.
    assert.deepEqual(s.saved.map((e) => e.data.description), which === 'form' ? [] : [UNSEEN]);

    await s.approveIt();
    assert.deepEqual(s.alerts(), []);
    assert.equal(s.record().approved?.description, UNSEEN);
    assert.equal(s.saved.at(-1)!.approved?.description, UNSEEN);
  });
}

test('read page: a change that arrives while the question is open is not approved', async (t) => {
  const s = await screen(t, 'read page');
  await s.press('Approve');
  s.change();
  await s.press('Yes, approve');
  assert.deepEqual(s.alerts(), [STALE]);
  assert.equal(s.record().approved, null);
});

test('form with typed text: another field changed meanwhile is shown first, and neither half goes through', async (t) => {
  const s = await screen(t, 'form');
  await s.type('problem', 'Strangers get in.');
  s.change();
  const there = s.record();
  await s.approveIt();
  assert.deepEqual(s.alerts(), ['This was changed somewhere else, so nothing was saved or approved. What you typed is still here. Read the newer text, then press Approve again.']);
  assert.deepEqual(s.record(), there);
  assert.equal(s.shown(), UNSEEN);
  assert.deepEqual(s.saved, []);

  await s.approveIt();
  assert.deepEqual(s.alerts(), []);
  assert.deepEqual([s.record().approved?.description, s.record().approved?.problem], [UNSEEN, 'Strangers get in.']);
  assert.equal(s.saved.length, 1);
});

test('form: Save then Approve works without the screen handing the saved record back', async (t) => {
  const s = await screen(t, 'form');
  await s.type('problem', 'Strangers get in.');
  await s.save();
  await s.approveIt();
  assert.deepEqual(s.alerts(), []);
  assert.equal(s.record().approved?.problem, 'Strangers get in.');
});
