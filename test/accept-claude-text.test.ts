// "Keep as mine" (experimental, off by default): the owner takes one field Claude wrote as their own without typing it
// again. Only who wrote that field changes, only the signed-in owner can do it, and the history says so.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter, TOKEN_SCOPES } from '../server/auth.ts';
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

// The shared page, plus what this form also asks of it.
const focused: string[] = [];
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.getElementById = (id: string) => ({ focus: () => focused.push(id) });
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

const PROBLEM = 'The door catches on the frame.';
const FIX = 'Oil the hinge.';
const SIGNED_IN_ONLY = 'Only you can keep text written by Claude as your own, signed in to the app. Access tokens cannot. Nothing was changed.';

/** A real server holding one issue: the name is the owner's, the problem, fix and severity are Claude's. */
async function setup({ on = true } = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, body?: unknown, hdr: Record<string, string> = { cookie }) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...from, ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const token = async (scope: string) => {
    const r = await call('POST', '/api/tokens', { name: scope, scope });
    return (method: string, path: string, body?: unknown) => call(method, path, body, { authorization: `Bearer ${r.json.token}` });
  };
  if (on) assert.equal((await call('POST', '/api/experimental', { keep_mine: true })).status, 200);
  const project = store.create({ kind: 'project', data: { name: 'Shed' } });
  const issue = store.create({
    kind: 'issue', project_id: project.id, data: { name: 'Door sticks', problem: PROBLEM, fix: FIX, severity: 'High' },
    prov: { name: 'user', problem: 'ai', fix: 'ai', severity: 'ai' }, actor: 'Claude Code',
  });
  const keep = (field: unknown, version = store.get(issue.id).updated_at) => call('PATCH', `/api/entities/${issue.id}`, { keep_mine: field, if_updated_at: version });
  /** Everything a refused try must leave alone. */
  const state = () => ({ entity: store.get(issue.id), history: db.prepare('SELECT COUNT(*) AS n FROM history WHERE entity_id = ?').get(issue.id) });
  return { db, store, app, from, cookie, call, token, project, issue, keep, state };
}

test('keep as mine: only that field loses the AI mark, no text changes, and the history says so', async () => {
  const { keep, issue, call, project } = await setup();
  const r = await keep('fix');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.data, issue.data);
  assert.deepEqual(r.json.prov, { name: 'user', problem: 'ai', fix: 'user', severity: 'ai' });
  assert.deepEqual([r.json.status, r.json.approved], [issue.status, null]);
  assert.notEqual(r.json.updated_at, issue.updated_at, 'an open screen can tell that something changed');
  const line = (await call('GET', `/api/projects/${project.id}/history`)).json[0];
  assert.deepEqual([line.action, line.actor, line.entity_id, line.summary], ['edited', 'You', issue.id, 'Kept Claude\'s text as your own in issue "Door sticks": Suggested fix']);
});

test('keep as mine: afterwards a drafts token may no longer change that field, only the others', async () => {
  const { keep, token, issue, store } = await setup();
  await keep('fix');
  const claude = await token('drafts');
  assert.equal((await claude('PATCH', `/api/entities/${issue.id}`, { data: { fix: 'Replace the door.' } })).status, 409);
  assert.equal((await claude('PATCH', `/api/entities/${issue.id}`, { data: { problem: 'It catches.' } })).status, 200);
  assert.equal(store.get(issue.id).data.fix, FIX);
});

for (const scope of TOKEN_SCOPES) {
  for (const on of [true, false]) {
    test(`keep as mine: a ${scope} token is refused with the setting ${on ? 'on' : 'off'}`, async () => {
      const { token, issue, state } = await setup({ on });
      const agent = await token(scope);
      const before = state();
      const r = await agent('PATCH', `/api/entities/${issue.id}`, { keep_mine: 'fix', if_updated_at: issue.updated_at });
      assert.equal(r.status, 403);
      assert.equal(r.json.error, SIGNED_IN_ONLY);
      assert.deepEqual(state(), before);
    });
  }
}

test('keep as mine: needs a login', async () => {
  const { call, issue, state } = await setup();
  const before = state();
  assert.equal((await call('PATCH', `/api/entities/${issue.id}`, { keep_mine: 'fix', if_updated_at: issue.updated_at }, {})).status, 401);
  assert.deepEqual(state(), before);
});

test('keep as mine: refused while the setting is off, with where to turn it on', async () => {
  const { keep, state } = await setup({ on: false });
  const before = state();
  const r = await keep('fix');
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'Nothing was changed. Turn on "Keep as mine" in Settings → Experimental first.');
  assert.deepEqual(state(), before);
});

test('keep as mine: refused for text the owner has not seen, a field without Claude\'s text, and other changes with it', async () => {
  const { keep, call, issue, store, state } = await setup();
  const old = issue.updated_at;
  store.update(issue.id, { data: { fix: 'Plane the door.' }, prov: { fix: 'ai' }, actor: 'Claude Code' });
  const before = state();
  const stale = await keep('fix', old);
  assert.equal(stale.status, 409);
  assert.match(stale.json.error, /changed somewhere else.*Reload the page/);
  const noVersion = await call('PATCH', `/api/entities/${issue.id}`, { keep_mine: 'fix' });
  assert.equal(noVersion.status, 409);
  for (const field of ['name', 'found_in', 'nonsense', '__proto__', 7, ['fix']]) {
    const r = await keep(field);
    assert.equal(r.status, 409, JSON.stringify(field));
    assert.match(r.json.error, /no text written by Claude.*Reload the page/);
  }
  for (const extra of [{ data: { problem: 'x' } }, { flags: { fix: 'clarify' } }]) {
    const r = await call('PATCH', `/api/entities/${issue.id}`, { keep_mine: 'fix', if_updated_at: store.get(issue.id).updated_at, ...extra });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /Send it by itself/);
  }
  assert.deepEqual(state(), before);
});

/** The issue open in its edit form, on that server. `net.sent` lists the changes the form asked for. */
async function form(t: TestContext, options: { on?: boolean } = {}) {
  const server = await setup(options);
  const { app, from, cookie, store, issue, project } = server;
  const net = { sent: [] as { request: string; body: any }[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') net.sent.push({ request: `${init.method} ${url}`, body: JSON.parse(String(init.body)) });
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });

  function Page() {
    const [entity, setEntity] = useState<Entity>(store.get(issue.id));
    return createElement('div', null, createElement(ToastHost),
      createElement(EntityEditor, { entity, kind: 'issue', projectId: project.id, onSaved: setEntity }));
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
  const field = (key: string) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`);
    assert.ok(found, `no field "${key}" on screen: ${box.textContent}`);
    return props(found);
  };
  const buttons = (): any[] => box.all().filter((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Keep as mine');
  const view = {
    offered: () => buttons().map((n) => props(n)['aria-label'] as string),
    buttons,
    props,
    outlined: (key: string) => /(^| )ai-suggestion( |$)/.test(field(key).className ?? ''),
    value: (key: string) => field(key).value as string,
    said: (role: 'status' | 'alert'): string[] => box.all().filter((n: any) => n.attributes.role === role).map((n: any) => n.textContent),
    async type(key: string, value: string) { await act(async () => field(key).onChange({ target: { value } })); },
    async press(label: string) {
      const button = buttons().find((n) => props(n)['aria-label'] === `Keep as mine: ${label}`);
      assert.ok(button, `no button for "${label}" on screen`);
      await act(async () => { await props(button).onClick(); });
      await settle();
    },
  };
  return { ...server, net, view };
}

test('keep as mine: the form offers nothing while the setting is off', async (t) => {
  const { view } = await form(t, { on: false });
  assert.deepEqual(view.offered(), []);
  assert.ok(view.outlined('fix'), 'the AI mark is still there');
});

test('keep as mine: one finger-sized button under each field Claude wrote, reachable by keyboard', async (t) => {
  const { view } = await form(t);
  assert.deepEqual(view.offered().sort(), ['Keep as mine: How bad is it?', 'Keep as mine: Suggested fix', 'Keep as mine: What is wrong?'].sort());
  for (const b of view.buttons()) {
    const p = view.props(b);
    assert.equal(p.type, 'button', 'a real button, which Enter in a field does not press');
    assert.match(p.className, /(^| )min-h-11( |$)/);
    assert.equal(p.tabIndex, undefined);
  }
});

test('keep as mine: pressing it clears that mark only, and what is typed elsewhere stays unsaved', async (t) => {
  const { view, net, store, issue } = await form(t);
  await view.type('problem', 'It catches at the top.');
  assert.deepEqual(view.offered().filter((l) => l.endsWith('What is wrong?')), [], 'text changed on screen is not offered');
  focused.length = 0;
  await view.press('Suggested fix');
  assert.deepEqual(net.sent.map((s) => [s.request, s.body]), [[`PATCH /api/entities/${issue.id}`, { keep_mine: 'fix', if_updated_at: issue.updated_at }]]);
  assert.ok(!view.outlined('fix'));
  assert.ok(view.outlined('severity') && view.outlined('problem'));
  assert.deepEqual(view.offered(), ['Keep as mine: How bad is it?']);
  assert.equal(view.value('fix'), FIX);
  assert.equal(view.value('problem'), 'It catches at the top.');
  assert.equal(store.get(issue.id).data.problem, PROBLEM);
  assert.deepEqual(focused, ['f-fix']);
  assert.ok(view.said('status').some((s) => s.startsWith('“Suggested fix” is now marked as yours.')), view.said('status').join(' | '));
  // A second one works on the new version of the record.
  await view.press('How bad is it?');
  assert.deepEqual(store.get(issue.id).prov, { name: 'user', problem: 'ai', fix: 'user', severity: 'user' });
  assert.deepEqual(view.said('alert'), []);
});

test('keep as mine: a refusal is shown by the button and changes nothing on screen', async (t) => {
  const { view, store, issue } = await form(t);
  store.update(issue.id, { data: { found_in: 'Winter' } });
  await view.press('Suggested fix');
  assert.equal(view.said('alert').length, 1);
  assert.match(view.said('alert')[0], /changed somewhere else.*Reload the page/);
  assert.ok(view.outlined('fix'));
  assert.equal(store.get(issue.id).prov.fix, 'ai');
});

test('keep as mine: the switch in Settings is labelled, finger-sized and shows its state', async () => {
  const { KeepMineSwitch } = await load('../web/src/pages-misc.tsx');
  const html = (on: boolean) => renderToStaticMarkup(createElement(KeepMineSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /Keep as mine\./);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
});
