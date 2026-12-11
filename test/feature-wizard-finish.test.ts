// How the new-feature questions end: the Review step, then Approve (with or without a roadmap phase), Save as an
// idea for later and Reject. The wizard is drawn into a fake page, on a real server, and every change it sends is noted.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { KINDS } from '../shared/schema.ts';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const featuresFile: string = '../web/src/features.tsx';
const { FeatureWizard } = await import(featuresFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);

interface Sent { method: string; url: string; body: unknown }

async function open(t: TestContext, { future = false } = {}) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const phase = store.create({ kind: 'phase', project_id: project.id, data: { name: 'First planting' } });

  const base = `/p/${project.id}`;
  const start = `${base}/features/${future ? 'future' : 'new'}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const router = createMemoryRouter([{
    element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } })),
    children: [{ path: start, element: createElement(FeatureWizard, { future }) }, { path: '*', element: null }],
  }], { initialEntries: [start] });
  const box = await draw(t, createElement(RouterProvider, { router }), (url) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1]))));
  t.after(() => router.dispose());

  // From here on, requests reach the real server. `refuseApproval` makes it turn down the approve route.
  const net = { sent: [] as Sent[], refuseApproval: '' };
  let saved = ''; // the saved record's version, read as its approval is asked for and so before approval changes it
  let shown = ''; // the version the screen holds when it saves, read before the save changes it
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/approve')) saved = store.get(url.split('/')[3]).updated_at;
    const method = init.method ?? 'GET';
    if (method === 'PATCH') shown = store.get(url.split('/')[3]).updated_at;
    if (method !== 'GET') net.sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/approve') && net.refuseApproval) return new Response(JSON.stringify({ error: net.refuseApproval }), { status: 409 });
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;

  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  /** Waits until the screen (or the address) shows what is expected. */
  const until = async (shown: () => unknown, what: string) => {
    const giveUp = Date.now() + 5000;
    while (!shown()) {
      assert.ok(Date.now() < giveUp, `never happened: ${what}. On screen: ${box.textContent}`);
      await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
    }
  };
  const buttons = () => all().filter((n) => n.nodeName === 'BUTTON');
  const click = async (button: any) => { await act(async () => { props(button).onClick({}); }); };
  const press = async (label: string) => {
    const found = buttons().filter((n) => n.textContent === label).at(-1); // a question comes after the page
    assert.ok(found, `no button "${label}"`);
    await click(found);
  };
  const headings = () => all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent as string);
  const field = (id: string) => { const n = all().find((x) => x.attributes.id === id); assert.ok(n, `no field "${id}"`); return n; };
  const type = (id: string, value: string) => act(async () => props(field(id)).onChange({ target: { value } }));
  /** Ticks "I am not sure about this yet" on the question being shown. */
  const unsure = () => act(async () => props(all().find((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox')).onChange({ target: { checked: true } }));
  /** The button that moves on from a question. It stands just before "Save and finish later", whatever it says. */
  const moveOn = async () => click(buttons()[buttons().findIndex((n) => n.textContent === 'Save and finish later') - 1]);
  const next = async () => {
    const before = headings()[0];
    await moveOn();
    await until(() => headings()[0] !== before, `the step after "${before}"`);
  };
  /** Names the idea, passes every other question by and goes on to the Approval step. */
  const toApproval = async () => {
    await type('name', 'Rain gauge');
    await type('description', 'Measure the rain.');
    while (headings()[0] !== 'Review') await next();
    await press('Continue to approval');
    net.sent.length = 0;
  };

  const feature = () => store.list({ project_id: project.id, kind: 'feature' })[0];
  const data = { origin: future ? 'Future feature planning' : 'Guided creation', name: 'Rain gauge', description: 'Measure the rain.', part_id: '' };
  return {
    net, store, project, phase, base, start, router, feature, until, press, headings, type, unsure, moveOn, next, toApproval, field, props,
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    items: () => all().filter((n) => n.nodeName === 'LI').map((n) => n.textContent as string),
    at: () => router.state.location.pathname,
    /** The save that every ending makes first. */
    save: (): Sent => ({ method: 'PATCH', url: `/api/entities/${feature().id}`, body: { data, flags: {}, if_updated_at: shown } }),
    approval: (): Sent => ({ method: 'POST', url: `/api/entities/${feature().id}/approve`, body: { if_updated_at: saved } }),
    async choosePhase(value: string) {
      await until(() => all().some((n) => n.nodeName === 'OPTION' && n.textContent === 'First planting'), 'the roadmap phases');
      await act(async () => props(field('phase')).onChange({ target: { value } }));
    },
  };
}

test('an empty short name is asked for, and nothing is sent', async (t) => {
  const v = await open(t);
  await v.type('name', '   ');
  await v.type('description', 'Measure the rain.');
  await v.moveOn();
  await v.until(() => v.alerts().length, 'the message about the name');
  assert.deepEqual(v.alerts(), ['Give it a short name first. You can change it later.']);
  assert.deepEqual(v.headings(), ['What do you want?']);
  assert.deepEqual(v.net.sent, []);
});

test('a saved idea whose name is erased says why it cannot be saved', async (t) => {
  const v = await open(t);
  await v.type('name', 'Rain gauge');
  await v.next();
  await v.press('Back');
  v.net.sent.length = 0;
  assert.doesNotMatch(v.text(), /Give the feature a name/);
  await v.type('name', '   ');
  assert.match(v.text(), /Give the feature a name\./);
  assert.equal(v.props(v.field('name'))['aria-describedby'], 'name-need');
  assert.deepEqual(v.net.sent, []);
  assert.equal(v.feature().title, 'Rain gauge');
});

test('Review shows the typed words, and which questions are unanswered or marked unsure', async (t) => {
  const v = await open(t);
  await v.type('name', 'Rain gauge');
  await v.type('description', 'Measure the rain.');
  await v.next();
  await v.type('problem', 'I water after rain.');
  await v.next();
  await v.unsure(); // who should use it: ticked and left empty
  await v.next();
  await v.next(); // how it works: left empty
  await v.type('expected_result', 'A number each morning.');
  await v.unsure(); // answered, but still unsure
  await v.next();
  assert.deepEqual(v.headings(), ['Review']);
  assert.match(v.text(), /What you requested \(your words\)Measure the rain\./);
  assert.match(v.text(), /I water after rain\./);
  assert.match(v.text(), /A number each morning\./);
  const unclear = v.items().filter((s) => /\((not answered|you marked it unsure)\)$/.test(s));
  const label = (key: string) => KINDS.feature.fields.find((f) => f.key === key)!.label;
  assert.deepEqual(unclear, [
    `${label('users')} (you marked it unsure)`,
    `${label('behavior')} (not answered)`,
    `${label('expected_result')} (you marked it unsure)`,
  ]);
});

test('Approve saves, approves once and opens the feature page', async (t) => {
  const v = await open(t);
  await v.toApproval();
  await v.press('Approve');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.deepEqual(v.net.sent, [v.save(), v.approval()]);
  assert.equal(v.at(), `${v.base}/features/${v.feature().id}`);
  assert.ok(v.feature().approved);
});

test('future feature: a chosen roadmap phase also sends one phase_feature link', async (t) => {
  const v = await open(t, { future: true });
  await v.toApproval();
  await v.choosePhase(v.phase.id);
  await v.press('Approve');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.deepEqual(v.net.sent, [v.save(), v.approval(),
    { method: 'POST', url: '/api/links', body: { project_id: v.project.id, from_id: v.feature().id, to_id: v.phase.id, type: 'phase_feature' } }]);
  assert.equal(v.at(), `${v.base}/features/${v.feature().id}`);
});

test('future feature: with no roadmap phase chosen, no link is sent', async (t) => {
  const v = await open(t, { future: true });
  await v.toApproval();
  await v.choosePhase(v.phase.id);
  await v.choosePhase(''); // changed their mind
  await v.press('Approve');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.deepEqual(v.net.sent, [v.save(), v.approval()]);
});

test('Save as an idea for later saves without approving', async (t) => {
  const v = await open(t);
  await v.toApproval();
  await v.press('Save as an idea for later');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.deepEqual(v.net.sent, [v.save()]);
  assert.equal(v.at(), `${v.base}/features/${v.feature().id}`);
  assert.equal(v.feature().approved, null);
});

test('Reject asks first, and Cancel sends nothing', async (t) => {
  const v = await open(t);
  await v.toApproval();
  const status = v.feature().status;
  await v.press('Reject');
  assert.ok(v.headings().includes('Reject this idea?'));
  assert.deepEqual(v.net.sent, []);
  await v.press('Cancel');
  await v.until(() => !v.headings().includes('Reject this idea?'), 'the question closing');
  assert.deepEqual(v.net.sent, []);
  assert.deepEqual(v.headings(), ['Approval']);
  assert.equal(v.at(), v.start);
  assert.equal(v.feature().status, status);
});

test('Reject, once confirmed, marks the idea Rejected and opens the Features list', async (t) => {
  const v = await open(t);
  await v.toApproval();
  await v.press('Reject');
  await v.press('Reject'); // the question's own button
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.deepEqual(v.net.sent, [v.save(),
    { method: 'POST', url: `/api/entities/${v.feature().id}/status`, body: { status: 'Rejected', confirmed: false } }]);
  assert.equal(v.at(), `${v.base}/features`);
  assert.equal(v.feature().status, 'Rejected');
});

test('a refused approval shows the planner\'s message and stays on the Approval step', async (t) => {
  const v = await open(t, { future: true });
  await v.toApproval();
  await v.choosePhase(v.phase.id);
  v.net.refuseApproval = 'Give it a name before approving.';
  await v.press('Approve');
  await v.until(() => v.alerts().length, 'the refusal');
  assert.deepEqual(v.alerts(), ['Give it a name before approving.']);
  assert.deepEqual(v.headings(), ['Approval']);
  assert.equal(v.at(), v.start);
  assert.deepEqual(v.net.sent, [v.save(), v.approval()]); // and no roadmap link
});
