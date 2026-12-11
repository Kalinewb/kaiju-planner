// The idea is changed somewhere else while the new-feature questions are open. Saving or approving from the questions
// must then change nothing, keep what was typed and show the newer text. Real server, fake page.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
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

/** Opens the questions, names the idea and answers the first one, so the idea is saved and the second question shows. */
async function open(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });

  const base = `/p/${project.id}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const router = createMemoryRouter([{
    element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } })),
    children: [{ path: `${base}/features/new`, element: createElement(FeatureWizard) }, { path: '*', element: null }],
  }], { initialEntries: [`${base}/features/new`] });
  const box = await draw(t, createElement(RouterProvider, { router }), (url) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1]))));
  t.after(() => router.dispose());

  // `beforeApproval` runs between the save and the approval, as a change made at that very moment would.
  const net = { sent: [] as string[], beforeApproval: () => {} };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (url.endsWith('/approve')) net.beforeApproval();
    if (method !== 'GET') net.sent.push(`${method} ${url.replace(/[0-9a-f-]{36}/, 'id')}`);
    return app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } });
  }) as typeof fetch;

  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const until = async (shown: () => unknown, what: string) => {
    const giveUp = Date.now() + 5000;
    while (!shown()) {
      assert.ok(Date.now() < giveUp, `never happened: ${what}. On screen: ${box.textContent}`);
      await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
    }
  };
  const buttons = () => all().filter((n) => n.nodeName === 'BUTTON');
  const press = async (label: string) => {
    const found = buttons().filter((n) => n.textContent === label).at(-1);
    assert.ok(found, `no button "${label}"`);
    await act(async () => { props(found).onClick({}); });
  };
  const heading = () => all().find((n) => n.nodeName === 'H2')?.textContent as string;
  const field = (id: string) => { const n = all().find((x) => x.attributes.id === id); assert.ok(n, `no field "${id}"`); return n; };
  const type = (id: string, value: string) => act(async () => props(field(id)).onChange({ target: { value } }));
  const next = async () => {
    const before = heading();
    await act(async () => { props(buttons()[buttons().findIndex((n) => n.textContent === 'Save and finish later') - 1]).onClick({}); });
    await until(() => heading() !== before, `the step after "${before}"`);
  };
  await type('name', 'Rain gauge');
  await type('description', 'Measure the rain.');
  await next();

  const feature = () => store.list({ project_id: project.id, kind: 'feature' })[0];
  return {
    net, store, project, press, heading, type, next, until, feature,
    value: (id: string) => props(field(id)).value as string,
    alert: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string).join(''),
    at: () => router.state.location.pathname,
    start: `${base}/features/new`,
    elsewhere: (data: Record<string, string>) => store.update(feature().id, { data }),
    async toApproval() {
      while (heading() !== 'Review') await next();
      await press('Continue to approval');
      net.sent.length = 0;
    },
  };
}

test('Save keeps the typed answers and does not write over a newer idea', async (t) => {
  const v = await open(t);
  await v.type('problem', 'I water after rain.');
  const newer = v.elsewhere({ description: 'Measure rain and snow.', problem: 'Frost.' });
  v.net.sent.length = 0;
  await v.press('Save and finish later');
  await v.until(() => v.alert(), 'the message about the newer text');

  assert.deepEqual(v.feature(), newer); // nothing was written
  assert.deepEqual(v.net.sent, ['PATCH /api/entities/id']);
  assert.equal(v.at(), v.start);
  assert.equal(v.value('problem'), 'I water after rain.');
  assert.match(v.alert(), /nothing was saved, approved or rejected/);
  assert.match(v.alert(), /Measure rain and snow\./);
  assert.match(v.alert(), /Frost\./);
  assert.match(v.alert(), /puts yours in place of the newer text/);

  // Having read it, saving again is the person's choice: their answer wins, and what they did not touch stays newer.
  await v.press('Save and finish later');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.equal(v.feature().data.problem, 'I water after rain.');
  assert.equal(v.feature().data.description, 'Measure rain and snow.');
});

test('Approve does not approve or write over a newer idea until its text has been shown', async (t) => {
  const v = await open(t);
  await v.toApproval();
  const newer = v.elsewhere({ description: 'Water the lawn too.' });
  await v.press('Approve');
  await v.until(() => v.alert(), 'the message about the newer text');

  assert.deepEqual(v.feature(), newer);
  assert.equal(v.feature().approved, null);
  assert.deepEqual(v.net.sent, ['PATCH /api/entities/id']); // approval was never asked for
  assert.equal(v.heading(), 'Approval');
  assert.match(v.alert(), /Water the lawn too\./);

  await v.press('Approve');
  await v.until(() => v.at() !== v.start, 'leaving the questions');
  assert.equal(v.feature().approved!.description, 'Water the lawn too.');
});

test('a change made between the save and the approval is not approved', async (t) => {
  const v = await open(t);
  await v.toApproval();
  v.net.beforeApproval = () => { v.net.beforeApproval = () => {}; v.elsewhere({ description: 'Just now.' }); };
  await v.press('Approve');
  await v.until(() => v.alert(), 'the message about the newer text');

  assert.equal(v.feature().approved, null);
  assert.equal(v.feature().data.description, 'Just now.');
  assert.match(v.alert(), /nothing was approved/);
  assert.match(v.alert(), /Just now\./);
});

test('a newer component is shown by its name, not its id', async (t) => {
  const v = await open(t);
  await v.toApproval();
  const shed = v.store.create({ kind: 'part', project_id: v.project.id, data: { name: 'Shed' } });
  v.elsewhere({ part_id: shed.id });
  await v.press('Approve');
  await v.until(() => v.alert(), 'the message about the newer text');
  assert.ok(!v.alert().includes(shed.id));
  assert.match(v.alert(), /a different component/); // it was added after the questions read the component list
});
