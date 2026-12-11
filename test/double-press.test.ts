// A second press never makes a second record, Enter moves to the next question, and a failure is said next to what was
// pressed: New project, the feature questions, the brief panel and the task box on a feature page.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const { NewProject } = await load('pages-projects.tsx');
const { FeatureWizard, FeatureDetail } = await load('features.tsx');
const { ScopeContext } = await load('scope.tsx');

const record = (id: string, kind: string, data: Record<string, string>): any => ({
  id, project_id: 'p1', kind, title: data.name ?? '', status: 'Idea', data, flags: {}, prov: {}, approved: kind === 'feature' ? data : null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01',
});

/**
 * Draws a page over a planner that notes every change sent to it. `held` keeps the replies back until `release()`,
 * as a slow connection does; `refuse` makes the requests whose address ends with it fail.
 */
async function open(t: TestContext, page: FunctionComponent<any>, props: object = {}) {
  const feature = record('f1', 'feature', { name: 'Dark mode' });
  const box = await draw(t, createElement('div'), () => []); // sets up the page React draws into
  const net = { sent: [] as string[], refuse: '', held: false, waiting: [] as (() => void)[] };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method !== 'GET' || url.endsWith('/brief')) { // building a brief takes a while too
      net.sent.push(`${method} ${url}`);
      if (net.held) await new Promise<void>((done) => net.waiting.push(done));
      if (net.refuse && url.endsWith(net.refuse)) return reply({ error: 'The planner is busy. Try again.' }, 500);
    }
    if (url.endsWith('/brief')) return reply({ markdown: '# Brief', complete: true, questions: [] });
    if (url === '/api/entities/f1') return reply(method === 'GET' ? { entity: feature, revisions: [], referencedBy: [] } : feature);
    if (url.startsWith('/api/entities/') && method !== 'GET') return reply(feature);
    if (method !== 'GET') return reply(record('n1', JSON.parse(String(init.body)).kind, { name: 'New' }));
    return reply(url.startsWith('/api/experimental') ? {} : []);
  }) as typeof fetch;

  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
  const router = createMemoryRouter([{
    element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project: record('p1', 'project', { name: 'P' }), reload() {} } })),
    children: [{ path: '/start/:fid', element: createElement(page, props) }, { path: '*', element: null }],
  }], { initialEntries: ['/start/f1'] });
  const host = (box as any).ownerDocument.createElement('div');
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); router.dispose(); });
  const wait = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await wait();

  const all = (): any[] => host.all();
  const of = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().filter(what).at(-1); assert.ok(n, `not on screen: ${name}. On screen: ${host.textContent}`); return n; };
  const button = (label: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent === label, label);
  const field = (name: string) => find((n) => n.attributes.id === name || n.attributes['aria-label'] === name, name);
  const form = (name: string) => find((n) => n.nodeName === 'FORM' && n.all().includes(field(name)), `a form around "${name}"`);
  const event = { preventDefault() {} };
  return {
    net, button, field, form, of,
    text: () => host.textContent as string,
    at: () => router.state.location.pathname,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    type: (name: string, value: string) => act(async () => of(field(name)).onChange({ target: { value } })),
    /** Presses a button `times` times before the screen is drawn again, which is faster than "disabled" can act. */
    async press(label: string, times = 1) { const p = of(button(label)); await act(async () => { for (let i = 0; i < times; i++) p.onClick(event); }); await wait(); },
    /** Enter in a one-line box: the browser submits the form around it. */
    async enter(name: string, times = 1) { const p = of(form(name)); await act(async () => { for (let i = 0; i < times; i++) p.onSubmit(event); }); await wait(); },
    async release() { net.held = false; await act(async () => { for (const go of net.waiting.splice(0)) go(); }); await wait(); },
    /** The form's buttons submit nothing themselves; one that did would be what Enter presses (Back, say). */
    plainButtons(name: string) { for (const b of form(name).all().filter((n: any) => n.nodeName === 'BUTTON')) assert.equal(of(b).type, 'button', b.textContent); },
  };
}

test('New project: Enter goes to the next question, and finishing twice makes one project', async (t) => {
  const v = await open(t, NewProject);
  await v.enter('q');
  assert.match(v.text(), /Give it a short name first/);
  await v.type('q', 'Garden');
  v.plainButtons('q');
  await v.enter('q');
  assert.match(v.text(), /Question 2 of/);
  v.plainButtons('q');
  assert.equal(v.field('q').nodeName, 'TEXTAREA'); // Enter there is a new line, which no handler takes over
  assert.equal(v.of(v.field('q')).onKeyDown, undefined);
  v.net.held = true;
  await v.press('Save and finish later', 2);
  for (const label of ['Back', 'Skip for now', 'Save and finish later']) assert.equal(v.of(v.button(label)).disabled, true, label);
  await v.release();
  assert.deepEqual(v.net.sent, ['POST /api/entities']);
  assert.equal(v.at(), '/p/n1/definition');
});

test('New project: Finish and review pressed twice makes one project, and a failure is said there', async (t) => {
  const v = await open(t, NewProject);
  await v.type('q', 'Garden');
  await v.press('Next');
  while (!v.text().includes('Finish and review')) await v.press('Skip for now');
  v.net.refuse = '/entities';
  await v.press('Finish and review', 2);
  assert.equal(v.net.sent.length, 1);
  assert.equal(v.alerts()[0]?.textContent, 'The planner is busy. Try again.');
  v.net.refuse = ''; v.net.sent.length = 0; v.net.held = true;
  await v.press('Finish and review', 2);
  assert.equal(v.of(v.button('Finish and review')).disabled, true);
  await v.release();
  assert.deepEqual(v.net.sent, ['POST /api/entities']);
});

for (const future of [false, true]) {
  test(`${future ? 'Future' : 'New'} feature questions: Enter moves on and a double press saves one feature`, async (t) => {
    const v = await open(t, FeatureWizard, { future });
    await v.type('name', 'Rain gauge');
    v.plainButtons('name');
    v.net.held = true;
    await v.enter('name', 2);
    assert.equal(v.of(v.button('Next')).disabled, true);
    assert.equal(v.of(v.button('Save and finish later')).disabled, true);
    await v.release();
    assert.deepEqual(v.net.sent, ['POST /api/entities']);
    assert.match(v.text(), /Step 2 of/);
    v.plainButtons('problem');
  });
}

/** Names the idea and passes the other questions by, up to the Approval step. */
async function toApproval(t: TestContext) {
  const v = await open(t, FeatureWizard);
  await v.type('name', 'Rain gauge');
  await v.press('Next');
  while (!v.text().includes('Continue to approval')) await v.press('Skip for now');
  await v.press('Continue to approval');
  v.net.sent.length = 0;
  return v;
}

for (const [label, then] of [['Approve', '/approve'], ['Save as an idea for later', '']]) {
  test(`feature questions: "${label}" pressed twice acts once`, async (t) => {
    const v = await toApproval(t);
    v.net.held = true;
    await v.press(label, 2);
    for (const b of ['Approve', 'Save as an idea for later', 'Reject']) assert.equal(v.of(v.button(b)).disabled, true, b);
    await v.release();
    await v.release();
    assert.deepEqual(v.net.sent, then ? ['PATCH /api/entities/f1', `POST /api/entities/f1${then}`] : ['PATCH /api/entities/f1']);
  });
}

for (const fails of ['/status', '/f1']) {
  test(`feature questions: a Reject that fails at ${fails} closes the question, says so and stays`, async (t) => {
    const v = await toApproval(t);
    await v.press('Reject');
    v.net.refuse = fails;
    await v.press('Reject', 2); // the question's own button, which comes after the page's
    assert.equal(v.net.sent.filter((s) => s.startsWith('PATCH')).length, 1);
    assert.doesNotMatch(v.text(), /Reject this idea\?/);
    assert.deepEqual(v.alerts().map((n) => n.textContent), ['The planner is busy. Try again.']);
    assert.match(v.text(), /Approval/);
    assert.equal(v.at(), '/start/f1');
  });
}

test('brief panel: it says it is working, and a double press saves one brief', async (t) => {
  const v = await open(t, FeatureDetail);
  v.net.held = true;
  await v.press('Generate brief', 2);
  assert.equal(v.of(v.button('Making the brief…')).disabled, true);
  await v.release();
  assert.equal(v.net.sent.length, 1);
  for (const label of ['Save draft', 'Approve this brief']) {
    v.net.sent.length = 0; v.net.held = true;
    await v.press(label, 2);
    for (const b of ['Save draft', 'Approve this brief', 'Regenerate (discards edits)']) assert.equal(v.of(v.button(b)).disabled, true, b);
    await v.release();
    await v.release();
    assert.equal(v.net.sent.filter((s) => s === 'POST /api/entities').length, 1, label);
  }
  v.net.refuse = '/entities';
  await v.press('Save draft');
  assert.deepEqual(v.alerts().map((n) => n.textContent), ['The planner is busy. Try again.']);
  assert.ok(v.text().indexOf('Approve this brief') < v.text().indexOf('The planner is busy'), 'said after the buttons');
});

test('task box: a double press adds one task, and a failure is said under the box', async (t) => {
  const v = await open(t, FeatureDetail);
  await v.type('New task name', 'Pick colours');
  v.net.refuse = '/entities';
  await v.enter('New task name');
  const card = v.form('New task name').parentNode;
  assert.deepEqual(v.alerts().map((n) => [n.textContent, n.parentNode === card]), [['Could not add the task “Pick colours”. The planner is busy. Try again. The name is still in the box, so you can press Add again.', true]]);
  assert.ok(card.textContent.startsWith('Tasks'));
  v.net.refuse = ''; v.net.sent.length = 0; v.net.held = true;
  await v.enter('New task name', 2);
  assert.equal(v.of(v.button('Add')).disabled, true);
  await v.release();
  assert.deepEqual(v.net.sent, ['POST /api/entities']);
  assert.equal(v.alerts().length, 0);
});
