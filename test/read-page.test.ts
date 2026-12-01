// Read first: a feature opens as a page to read (Status, Approve, text, tasks, issues), with Edit for the form
// and Done to come back. ReadView is drawn to markup; the whole page is drawn into a fake page on a real server.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { blocksPage, unsaved } from '../web/src/unsaved.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// What the page needs beyond the shared fake one: finding a field by id, scrolling to it and focusing it.
const scrolled: FakeNode[] = []; const focused: FakeNode[] = [];
Object.assign(FakeNode.prototype, {
  scrollIntoView(this: FakeNode) { scrolled.push(this); },
  focus(this: FakeNode) { focused.push(this); },
  contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); },
});
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.getElementById = (id: string) => page.body?.all().find((n: FakeNode) => n.attributes.id === id) ?? null;
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { ReadView, firstFlagged } = await load('../web/src/read-view.tsx');
const { FeatureDetail } = await load('../web/src/features.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

const entity = (over: Record<string, unknown> = {}) => ({
  id: 'f1', project_id: 'p1', kind: 'feature', status: 'In development', title: 'Latch', approved: null, approved_at: null,
  data: { name: 'Latch', description: 'Keeps the gate shut.\nEven in wind.', problem: 'The gate swings open.', acceptance: '- It clicks\n- It holds' },
  prov: {}, flags: {}, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over,
});
const draw = (e: unknown, openIssues = 1) => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/p/p1/features/f1'] }, createElement(ReadView, { entity: e, openIssues, onChanged() {} })));

test('read page: the Status select is labelled and tied to its plain line', () => {
  const html = draw(entity());
  assert.match(html, /<select[^>]*aria-label="Status"/);
  const described = /aria-describedby="([^"]+)"/.exec(html)?.[1];
  assert.ok(described, 'the select names the line that explains it');
  assert.match(html, new RegExp(`<p id="${described}"[^>]*>Being built · 1 open issue</p>`));
});

test('read page: Approve shows for an unapproved feature and for unapproved changes, and hides otherwise', () => {
  const data = entity().data;
  assert.match(draw(entity()), />Approve</);
  assert.match(draw(entity({ approved: { ...data, description: 'Older' } })), />Approve these changes</);
  const same = draw(entity({ approved: { ...data }, approved_at: '2026-12-01T00:00:00Z' }));
  assert.doesNotMatch(same, /<button/, 'no Approve button');
});

test('read page: the sections read as plain text, with no scroll box and nothing cut off', () => {
  const html = draw(entity());
  assert.match(html, /Keeps the gate shut\.\nEven in wind\./);
  assert.match(html, /whitespace-pre-wrap/);
  assert.match(html, /<li[^>]*>It clicks<\/li>/);
  assert.doesNotMatch(html, /overflow-auto|overflow-y|overflow-x|overflow-scroll|truncate|line-clamp|max-h-/);
  const bare = draw(entity({ data: { name: 'Latch', description: 'Keeps the gate shut.' } }));
  assert.match(bare, /Not written yet: Why, How you&#x27;ll know it works\. Press Edit to add them\./);
  assert.doesNotMatch(html, /Not written yet/);
});

test('read page: a field marked as unclear is named and linked to the form at that field', () => {
  assert.equal(firstFlagged(entity({ flags: { problem: 'clarify', description: 'undecided' } }))?.key, 'description'); // the form's own order
  const html = draw(entity({ flags: { problem: 'clarify', description: 'undecided' } }));
  assert.match(html, /2 fields are marked as unclear/);
  assert.match(html, /href="\/p\/p1\/features\/f1\?edit=1#f-description"/);
  assert.doesNotMatch(draw(entity()), /marked as unclear/);
});

// ---- the whole page, on a real server ----

async function open(t: TestContext, { on = true, at = '', approved = true, flags = {} as Record<string, 'clarify' | 'undecided'> } = {}) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Gate' } });
  store.create({ kind: 'page', project_id: project.id, data: { name: 'Gate screen', part_id: part.id } });
  const feature = store.create({ kind: 'feature', project_id: project.id, flags, data: { name: 'Latch', part_id: part.id, description: 'Keeps the gate shut.', problem: 'It swings.', acceptance: 'It clicks' } });
  if (approved) store.approve(feature.id);
  store.create({ kind: 'task', project_id: project.id, data: { name: 'Fit the latch', feature_id: feature.id } });
  const other = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Hinge' } });
  const mine = store.create({ kind: 'issue', project_id: project.id, data: { name: 'Latch sticks', feature_id: feature.id } });
  store.create({ kind: 'issue', project_id: project.id, data: { name: 'Somebody else', feature_id: other.id } });
  const closed = store.create({ kind: 'issue', project_id: project.id, data: { name: 'Old problem', feature_id: feature.id } });
  store.setStatus(closed.id, 'Verified');
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => { asked.push(String(url)); return app.request(String(url), { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } }); }) as typeof fetch;
  if (on) await fetch('/api/experimental', { method: 'POST', body: JSON.stringify({ read_first: true }) });

  const { createRoot } = await import('react-dom/client');
  const base = `/p/${project.id}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const routes = [{ element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project, reload() {}, error: null } })),
    children: [{ path: `${base}/features/:fid`, element: createElement(FeatureDetail) }] }];
  const router = createMemoryRouter(routes, { initialEntries: [`${base}/features/${feature.id}${at}`] });
  const box: FakeNode = page.createElement('div');
  page.body = box;
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; page.body = null; });
  const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 40)); }); };
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();
  const text = () => box.textContent;
  const find = (name: string, match: (n: FakeNode) => boolean) => box.all().filter((n) => n.nodeName === name && match(n));
  const link = (label: string) => find('A', (n) => n.textContent === label)[0];
  const click = async (n: FakeNode) => { await act(async () => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!].onClick?.({ preventDefault() {}, button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, currentTarget: n })); await settle(); };
  return { box, router, base, feature, mine, part, asked, text, find, link, click, settle };
}

test('read page: with the setting on, a feature opens as a page with Status, Approve, tasks, open issues, Design and Edit', async (t) => {
  const v = await open(t, { approved: false });
  assert.equal(v.find('SELECT', (n) => n.attributes['aria-label'] === 'Status').length, 1, 'one Status select');
  assert.ok(v.find('BUTTON', (n) => n.textContent === 'Approve').length === 1, 'Approve is there while it waits');
  assert.equal(v.find('TEXTAREA', () => true).length, 0, 'no form fields');
  assert.match(v.text(), /Keeps the gate shut\./);
  assert.match(v.text(), /Tasks can be added after you approve this feature\./, 'tasks wait for approval, as in the form');
  assert.match(v.text(), /Latch sticks/);
  assert.doesNotMatch(v.text(), /Somebody else|Old problem/, 'only this feature\'s open issues');
  assert.equal(v.link('Latch sticks')?.attributes.href, `${v.base}/issues?issue=${v.mine.id}`);
  assert.equal(v.link('Design')?.attributes.href, `${v.base}/n/${v.part.id}/design`);
  assert.equal(v.link('Edit')?.attributes.href, `${v.base}/features/${v.feature.id}?edit=1`);
  assert.equal(v.link('Done'), undefined);
});

test('read page: an approved feature has the Add task form, and no Approve button', async (t) => {
  const v = await open(t);
  assert.equal(v.find('INPUT', (n) => n.attributes['aria-label'] === 'New task name').length, 1);
  assert.match(v.text(), /Fit the latch/);
  assert.equal(v.find('BUTTON', (n) => n.textContent === 'Approve').length, 0);
});

test('read page: History is folded and nothing of it is drawn or asked for until it is opened', async (t) => {
  const v = await open(t);
  const history = v.find('DETAILS', (n) => n.textContent.startsWith('History'))[0];
  assert.ok(history, 'a History fold');
  assert.equal(history.all().filter((n) => n.nodeName !== '#text').length, 1, 'only its summary is on the page');
  assert.ok(!v.asked.some((u) => u.includes('/history')), 'the history was not asked for');
  assert.doesNotMatch(v.text(), /Current: approved/);
  await act(async () => { (history as any)[Object.keys(history).find((k) => k.startsWith('__reactProps'))!].onToggle({ currentTarget: { open: true } }); });
  await v.settle();
  assert.match(v.text(), /Current: approved/);
  assert.ok(v.asked.some((u) => u.includes('/history')));
});

test('read page: Edit shows today\'s form with Done, and Done is held back while something is unsaved', async (t) => {
  const v = await open(t, { at: '?edit=1' });
  assert.ok(v.find('TEXTAREA', () => true).length > 0, 'the form');
  assert.equal(v.find('SELECT', (n) => n.attributes['aria-label'] === 'Status').length, 1);
  const done = v.link('Done');
  assert.equal(done?.attributes.href, `${v.base}/features/${v.feature.id}`);
  assert.equal(v.link('Edit'), undefined);
  // Back to the page by any route (Done, Back) asks first when the form holds changes, and not otherwise.
  const from = { pathname: '/p/p1/features/f1', search: '?edit=1' }; const to = { pathname: '/p/p1/features/f1', search: '' };
  assert.equal(blocksPage({ currentLocation: from, nextLocation: to }), false);
  assert.equal(blocksPage({ currentLocation: { ...from, search: '' }, nextLocation: from }), false);
  const typed = { panel: null, dirty: true };
  const forget = unsaved.add(typed);
  assert.equal(blocksPage({ currentLocation: from, nextLocation: to }), true, 'Done asks while the form holds changes');
  assert.equal(blocksPage({ currentLocation: { ...from, search: '' }, nextLocation: from }), false, 'Edit does not');
  forget();
});

test('read page: the flags link opens the form and focuses the flagged field', async (t) => {
  const v = await open(t, { flags: { problem: 'clarify' } });
  assert.match(v.text(), /One field is marked as unclear/);
  const flagged = v.link('Open “Why do you want it?” to fix it') ?? v.find('A', (n) => /to fix it/.test(n.textContent))[0];
  assert.ok(flagged, 'the flags link');
  assert.match(flagged.attributes.href, /\?edit=1#f-problem$/);
  const edit = await open(t, { flags: { problem: 'clarify' }, at: '?edit=1#f-problem' });
  const field = edit.find('TEXTAREA', (n) => n.attributes.id === 'f-problem')[0];
  assert.ok(field, 'the flagged field is on the page');
  assert.ok(scrolled.includes(field) && focused.includes(field), 'scrolled to and focused');
});

test('read page: with the setting off the feature page is the form, with no Edit or Done', async (t) => {
  const v = await open(t, { on: false });
  assert.ok(v.find('TEXTAREA', () => true).length > 0);
  assert.equal(v.link('Edit'), undefined);
  assert.equal(v.link('Done'), undefined);
  assert.ok(!v.asked.some((u) => u.includes('kind=issue')), 'the read page lists are not asked for');
  const asOff = await open(t, { on: false, at: '?edit=1' });
  assert.equal(asOff.link('Done'), undefined);
});
