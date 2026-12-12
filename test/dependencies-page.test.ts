// The Dependencies page on screen: adding a relationship, the impact check and Claude's suggestions.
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
import { saveAiSettings } from '../server/ai.ts';
import type { FetchLike } from '../server/ai.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The page scrolls its error message into view.
Object.assign(FakeNode.prototype, { scrollIntoView() {} });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Dependencies } = await import(planningFile);

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

/** A project with one component holding four features, and one feature outside it. */
function planner() {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Shop' } });
  const make = (kind: string, data: Record<string, unknown>) => store.create({ kind, project_id: project.id, data });
  const part = make('part', { name: 'Checkout' });
  const feature = (name: string, part_id?: string) => make('feature', part_id ? { name, part_id } : { name });
  const payment = feature('Payment', part.id), basket = feature('Basket', part.id), coupons = feature('Coupons', part.id), receipts = feature('Receipts', part.id);
  const accounts = feature('Accounts');
  const links = () => store.links(project.id).map((l) => ({ from_id: l.from_id, to_id: l.to_id, type: l.type, confirmed: !!l.confirmed, source: l.source }));
  return { store, project, make, payment, basket, coupons, receipts, accounts, links };
}

/** Draws the Dependencies page over that planner. With `claude`, the assistant is on and answers with it. */
async function show(t: TestContext, { store, project }: ReturnType<typeof planner>, claude?: { status?: number; content?: unknown[] }) {
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  /** Stands in for Anthropic, so nothing goes over the network. */
  const fetchImpl: FetchLike = async () => {
    assert.ok(claude, 'the assistant is off, so Claude must not be asked');
    const status = claude.status ?? 200;
    return { ok: status < 400, status, json: async () => (status < 400 ? { content: claude.content } : { error: { message: 'boom' } }) };
  };
  if (claude) saveAiSettings(store.db, { apiKey: 'sk-ant-test-key-abcdefghij1234', enabled: true });
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), fetchImpl });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  /** Every request that would change something, or ask Claude. */
  const sent: { to: string; body: any }[] = [];
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    asked.push(String(url));
    if (init?.method && init.method !== 'GET') sent.push({ to: `${init.method} ${url}`, body: JSON.parse(String(init.body)) });
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Dependencies) }))))));

  const until = async (done: () => unknown) => {
    for (let i = 0; i < 200; i++) { if (done()) return; await wait(); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const labelled = (label: string) => box.all().find((n) => n.attributes['aria-label'] === label);
  await until(() => labelled('First feature') && asked.includes('/api/ai/status'));
  await wait(); // let the assistant's answer reach the screen

  const choose = async (label: string, value: string) => {
    const select = labelled(label);
    assert.ok(select, `no list "${label}"`);
    await act(async () => { props(select).onChange({ target: { value } }); });
  };
  const buttons = (label: string) => box.all().filter((b) => b.nodeName === 'BUTTON' && b.textContent === label);
  const press = async (label: string, which = 0) => {
    const button = buttons(label)[which];
    assert.ok(button, `no ${label} button in: ${box.textContent}`);
    await act(async () => { await props(button).onClick(); });
  };
  /** Fills in "Add a relationship" and submits it. */
  const add = async (first: string, second: string, sure: boolean) => {
    await choose('First feature', first);
    await choose('Second feature', second);
    const tick = box.all().find((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox')!;
    await act(async () => { props(tick).onChange({ target: { checked: sure } }); });
    const form = box.all().find((n) => n.nodeName === 'FORM')!;
    await act(async () => { await props(form).onSubmit({ preventDefault() {} }); });
  };
  const alerts = () => box.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent);
  /** The part of the impact check under the heading that starts this way. */
  const section = (heading: RegExp) => {
    const found = box.all().find((n) => n.nodeName === 'DIV' && n.childNodes[0]?.attributes.class === 'font-medium' && heading.test(n.childNodes[0].textContent));
    assert.ok(found, `no section ${heading} in: ${box.textContent}`);
    return found.childNodes.slice(1).map((n) => n.textContent).join('\n');
  };
  return { box, sent, until, choose, buttons, press, add, alerts, section };
}

for (const sure of [false, true]) {
  test(`Add a relationship with the box ${sure ? 'ticked saves it as confirmed' : 'unticked saves it as possible'}`, async (t) => {
    const data = planner();
    const view = await show(t, data);
    await view.add(data.payment.id, data.basket.id, sure);
    await view.until(() => view.box.textContent.includes('"Payment" needs "Basket"'));
    assert.equal(view.sent.length, 1);
    assert.equal(view.sent[0].body.confirmed, sure);
    assert.deepEqual(data.links(), [{ from_id: data.payment.id, to_id: data.basket.id, type: 'depends_on', confirmed: sure, source: 'user' }]);
    assert.deepEqual(view.alerts(), []);
  });
}

test('a refused relationship says why on the page', async (t) => {
  const data = planner();
  data.store.addLink({ project_id: data.project.id, from_id: data.payment.id, to_id: data.basket.id, type: 'depends_on', confirmed: false });
  const view = await show(t, data);
  await view.add(data.payment.id, data.basket.id, true);
  await view.until(() => view.alerts().length);
  assert.deepEqual(view.alerts(), ['That relationship already exists, so nothing was saved. Open the existing one if you want to change it.']);
  assert.equal(data.links().length, 1);
  assert.equal(data.links()[0].confirmed, false);
});

test('the impact check lists confirmed and possible relationships, tasks and unlinked features', async (t) => {
  const data = planner();
  const link = (to_id: string, confirmed: boolean) => data.store.addLink({ project_id: data.project.id, from_id: data.payment.id, to_id, type: 'depends_on', confirmed });
  link(data.accounts.id, true);
  link(data.basket.id, false);
  data.store.approve(data.payment.id);
  data.store.approve(data.basket.id);
  data.make('task', { name: 'Take card details', feature_id: data.payment.id });
  data.make('task', { name: 'Count the items', feature_id: data.basket.id });
  const view = await show(t, data);
  await view.choose('Feature to check', data.payment.id);

  const known = view.section(/^Known/), possible = view.section(/^Possible/), component = view.section(/^Component/), tasks = view.section(/^Tasks/);
  assert.match(known, /"Payment" needs "Accounts"/);
  assert.doesNotMatch(known, /Basket/);
  assert.match(possible, /"Payment" needs "Basket"/);
  assert.doesNotMatch(possible, /Accounts/);
  assert.match(component, /Checkout/);
  assert.match(component, /no recorded link: (Coupons, Receipts|Receipts, Coupons)\./);
  assert.doesNotMatch(component, /Basket|Accounts|Payment/);
  assert.match(tasks, /Take card details/);
  assert.doesNotMatch(tasks, /Count the items/);
});

/** What Claude answers: Payment may need the basket, and may be related to coupons. */
const suggestions = (data: ReturnType<typeof planner>) => ({ content: [
  { type: 'tool_use', name: 'suggest_relationship', input: { from_feature_id: data.payment.id, to_feature_id: data.basket.id, type: 'depends_on', reason: 'Paying needs something to pay for' } },
  { type: 'tool_use', name: 'suggest_relationship', input: { from_feature_id: data.payment.id, to_feature_id: data.coupons.id, type: 'related', reason: 'Both change the price' } },
] });

test('“Add as possible (not confirmed)” saves a suggestion as unconfirmed and from AI, and takes it off the list', async (t) => {
  const data = planner();
  const view = await show(t, data, suggestions(data));
  await view.press('Suggest relationships');
  await view.until(() => view.buttons('Add as possible (not confirmed)').length === 2);
  await view.press('Add as possible (not confirmed)');
  await view.until(() => view.buttons('Add as possible (not confirmed)').length === 1);

  const saved = view.sent.at(-1)!;
  assert.equal(saved.to, 'POST /api/links');
  assert.equal(saved.body.source, 'ai');
  assert.equal(saved.body.confirmed, false);
  assert.deepEqual(data.links(), [{ from_id: data.payment.id, to_id: data.basket.id, type: 'depends_on', confirmed: false, source: 'ai' }]);
  assert.doesNotMatch(view.box.textContent, /Paying needs something to pay for/);
  assert.match(view.box.textContent, /Both change the price/);
});

test('“Dismiss” takes a suggestion off the list without saving it', async (t) => {
  const data = planner();
  const view = await show(t, data, suggestions(data));
  await view.press('Suggest relationships');
  await view.until(() => view.buttons('Dismiss').length === 2);
  await view.press('Dismiss', 1);
  await wait();

  assert.equal(view.buttons('Dismiss').length, 1);
  assert.match(view.box.textContent, /Paying needs something to pay for/);
  assert.doesNotMatch(view.box.textContent, /Both change the price/);
  assert.deepEqual(view.sent.map((s) => s.to), ['POST /api/ai/suggest-links']);
  assert.deepEqual(data.links(), []);
});

test('a failed request for suggestions shows its message', async (t) => {
  const view = await show(t, planner(), { status: 500 });
  await view.press('Suggest relationships');
  await view.until(() => view.alerts().length);
  assert.equal(view.alerts().length, 1);
  assert.match(view.alerts()[0], /Anthropic|Claude/);
  assert.equal(view.buttons('Add as possible (not confirmed)').length, 0);
  assert.equal(view.buttons('Suggest relationships').length, 1); // ready to try again
});

test('with the assistant off there is no card asking Claude', async (t) => {
  const view = await show(t, planner());
  assert.equal(view.buttons('Suggest relationships').length, 0);
  assert.doesNotMatch(view.box.textContent, /Ask Claude/);
});
