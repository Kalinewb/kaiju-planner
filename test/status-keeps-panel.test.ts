// Changing the status inside an edit panel saves it, and nothing else happens: the panel stays open, typed text and a
// typed comment stay on screen, and nothing is asked. Each page that holds the form is drawn by React into just
// enough of a page and talks to a real server holding its records in memory.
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

// The shared page, plus what these screens also ask of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, scrollTo() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Kanban, Roadmap } = await load('../web/src/planning.tsx');
const { Structure } = await load('../web/src/structure.tsx');
const { IssuesPage } = await load('../web/src/issues.tsx');
const { Collection } = await load('../web/src/pages-misc.tsx');
const { FeatureDetail } = await load('../web/src/features.tsx');
const { Definition } = await load('../web/src/pages-projects.tsx');
const { unsaved } = await load('../web/src/unsaved.ts');

/** A real, logged-in server with one project. `net.sent` lists the changes the screen asked for, in order. */
function planner(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const net = { sent: [] as string[] };
  let cookie = '';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const request = `${init?.method ?? 'GET'} ${url}`;
    if (!request.startsWith('GET ')) net.sent.push(request);
    if (!cookie) {
      const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
      cookie = login.headers.get('set-cookie')!.split(';')[0];
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const add = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  return { store, net, project, add };
}

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws `page` at `path` of the project, as the app does. */
async function open(t: TestContext, project: Entity, path: string, page: () => unknown, at = path) {
  const { createRoot } = await import('react-dom/client');
  const context = { project, reload() {}, error: null, expState: {} };
  const router = createMemoryRouter(
    [{ path: '/p/:pid', element: createElement(Outlet, { context }), children: [{ path, element: createElement(page as any) }] }],
    { initialEntries: [`/p/${project.id}/${at}`] },
  );
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { unsaved.pending()?.stay(); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await settle();

  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  const field = (id: string): any => elements().find((n) => props(n)?.id === id || props(n)?.['aria-label'] === id);
  const view = {
    field,
    text: () => box.textContent as string,
    dialogs: () => elements().filter((n) => n.attributes.role === 'dialog'),
    value(id: string): string { const found = field(id); assert.ok(found, `no field "${id}" on screen: ${box.textContent}`); return props(found).value; },
    async change(id: string, value: string) {
      assert.ok(field(id), `no field "${id}" on screen: ${box.textContent}`);
      await act(async () => props(field(id)).onChange({ target: { value } }));
      await settle();
    },
    /** Presses the button whose words, or label, match. */
    async press(name: string | RegExp) {
      const button = elements().find((n) => n.nodeName === 'BUTTON' && (typeof name === 'string' ? n.textContent === name || props(n)['aria-label'] === name : name.test(n.textContent)));
      assert.ok(button, `no button ${name} on screen: ${box.textContent}`);
      await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
    async save() {
      const form = elements().find((n) => n.nodeName === 'FORM' && n.all().some((c: any) => c.nodeName === 'BUTTON' && c.textContent === 'Save'));
      assert.ok(form, 'no form with a Save button on screen');
      await act(async () => props(form).onSubmit({ preventDefault() {} }));
      await settle();
    },
  };
  return view;
}

type View = Awaited<ReturnType<typeof open>>;
const NOTE = 'Typed, not saved yet';
const COMMENT = 'Typed, not added yet';

/** Types in the open form and its comment box, picks a status, and checks that only the status was saved. */
async function changeStatus(view: View, net: { sent: string[] }, store: Store, record: Entity, box: string, to: string) {
  await view.change(`f-${box}`, NOTE);
  await view.change('New comment', COMMENT);
  net.sent.length = 0;
  await view.change(`status-${record.id}`, to);

  assert.equal(unsaved.pending(), null, 'nothing is asked');
  assert.deepEqual(net.sent, [`POST /api/entities/${record.id}/status`]);
  assert.equal(store.get(record.id).status, to);
  assert.equal(view.value(`status-${record.id}`), to);
  assert.equal(view.value(`f-${box}`), NOTE);
  assert.equal(view.value('New comment'), COMMENT);
  assert.ok(!store.get(record.id).data[box], 'the typed text is not saved');
  assert.ok(unsaved.mustAsk({ by: 'leaving the app' }), 'it still counts as unsaved');
}

/** Saving afterwards keeps the new status. The comment is given up in the question that Save asks first. */
async function saveKeepsStatus(view: View, store: Store, record: Entity, box: string, to: string) {
  await view.save();
  // The app shows this question over every page; here it is answered the way its button does.
  assert.equal(unsaved.pending()?.words.leave, 'Discard comment and save');
  await act(async () => unsaved.pending()!.leave());
  await settle();
  assert.equal(store.get(record.id).data[box], NOTE);
  assert.equal(store.get(record.id).status, to);
}

test('Tasks: the panel stays open, the card behind moves, and a later Save keeps the new status', async (t) => {
  const { store, net, project, add } = planner(t);
  const task = add('task', { name: 'Paint the fence' });
  const view = await open(t, project, 'tasks', Kanban);
  await view.press('Paint the fence');

  await changeStatus(view, net, store, task, 'description', 'In progress');
  assert.equal(view.dialogs().length, 1, 'the panel is still open');
  assert.equal(view.value('Move Paint the fence'), 'In progress');

  await saveKeepsStatus(view, store, task, 'description', 'In progress');
  assert.equal(view.dialogs().length, 0, 'Save closes the panel, as before');
});

test('Tasks: "Completed" still asks to confirm, and the typed text stays through that', async (t) => {
  const { store, project, add } = planner(t);
  const task = add('task', { name: 'Paint the fence' });
  const view = await open(t, project, 'tasks', Kanban);
  await view.press('Paint the fence');
  await view.change('f-description', NOTE);

  await view.change(`status-${task.id}`, 'Completed');
  assert.notEqual(store.get(task.id).status, 'Completed');
  await view.press('Yes, it is completed');

  assert.equal(store.get(task.id).status, 'Completed');
  assert.equal(view.value(`status-${task.id}`), 'Completed');
  assert.equal(view.value('f-description'), NOTE);
  assert.equal(view.dialogs().length, 1);
});

test('Roadmap: the phase panel stays open', async (t) => {
  const { store, net, project, add } = planner(t);
  const phase = add('phase', { name: 'Spring' });
  const view = await open(t, project, 'roadmap', Roadmap);
  await view.press('Edit');

  await changeStatus(view, net, store, phase, 'goals', 'In progress');
  assert.equal(view.dialogs().length, 1);
  assert.equal(view.value('Status of Spring'), 'In progress');
});

test('Structure: the component panel stays open', async (t) => {
  const { store, net, project, add } = planner(t);
  const part = add('part', { name: 'Shed' });
  const view = await open(t, project, 'structure', Structure);
  await view.press('Actions for Shed');
  await view.press('Edit');
  const to = view.field(`status-${part.id}`).options.map((o: any) => o.textContent).find((s: string) => s !== part.status)!;

  await changeStatus(view, net, store, part, 'description', to);
  assert.equal(view.dialogs().length, 1);
});

test('Issues: the issue panel stays open', async (t) => {
  const { store, net, project, add } = planner(t);
  const issue = add('issue', { name: 'Gate sticks' });
  const view = await open(t, project, 'issues', IssuesPage);
  await view.press(/Gate sticks/);

  await changeStatus(view, net, store, issue, 'problem', 'Fixed (needs retest)');
  assert.equal(view.dialogs().length, 1);
});

for (const [kind, box, to] of [['debt', 'description', 'Resolved'], ['decision', 'question', 'Proposed']]) {
  test(`${kind} list: the panel stays open`, async (t) => {
    const { store, net, project, add } = planner(t);
    const record = add(kind, { name: 'Old gutter' });
    const view = await open(t, project, 'list', () => createElement(Collection, { kind: kind as 'debt' }));
    await view.press(/Old gutter/);
    assert.notEqual(record.status, to);

    await changeStatus(view, net, store, record, box, to);
    assert.equal(view.dialogs().length, 1);
  });
}

test('Feature page: the new status shows and the typed text stays', async (t) => {
  const { store, net, project, add } = planner(t);
  const feature = add('feature', { name: 'Dark mode' });
  const view = await open(t, project, 'features/:fid', FeatureDetail, `features/${feature.id}`);
  const to = 'Under review';

  await changeStatus(view, net, store, feature, 'description', to);
  await saveKeepsStatus(view, store, feature, 'description', to);
});

test('Project definition: the new status shows and the typed text stays', async (t) => {
  const { store, net, project } = planner(t);
  const view = await open(t, project, 'definition', Definition);
  const to = view.field(`status-${project.id}`).options.map((o: any) => o.textContent).find((s: string) => s !== project.status)!;

  await changeStatus(view, net, store, project, 'problem', to);
  await saveKeepsStatus(view, store, project, 'problem', to);
});
