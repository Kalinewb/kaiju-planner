// A name or title that was erased is never saved, whichever way the person tries: the Save button, Enter, a box that
// saves by itself, or a box that saves when it is left. Each says why next to the box, never says "Saved.", and sends
// nothing. The real screens are drawn by React into just enough of a page and talk to a real server held in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter, Outlet, RouterProvider, Route, Routes, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { Entity } from '../shared/schema.ts';
import { newEl } from '../shared/uikit.ts';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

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
doc.querySelectorAll = () => [];
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');
const { Lightbox } = await load('../web/src/looks.tsx');
const { QaPage } = await load('../web/src/qa.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');
const { pageSaves, qaSaves } = await load('../web/src/page-saves.ts') as typeof import('../web/src/page-saves.ts');
const { createRoot } = await import('react-dom/client');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** A real, logged-in server with a project, and a log of every change asked of it (`sent`: method, path and body). */
async function server(t: TestContext) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method && init.method !== 'GET') sent.push(`${init.method} ${url} ${init.body ?? ''}`);
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  return { store, project, sent };
}

/** Draws a screen. `settle()` waits until it has finished asking the planner for things. */
async function mount(t: TestContext, screen: ReactElement) {
  const box: FakeNode = doc.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(screen));
  const settle = screenSettler(box);
  await settle();
  const elements = (): any[] => box.all().filter((n: any) => n.nodeType === 1);
  /** The text of whatever an element says describes it. */
  const described = (ids: string | undefined): string[] => (ids?.split(' ') ?? []).map((id) => elements().find((n) => props(n)?.id === id)?.textContent);
  return {
    box, settle, elements, described,
    said: (role: 'status' | 'alert'): string[] => elements().filter((n) => n.attributes.role === role).map((n) => n.textContent).filter(Boolean),
    text: () => box.textContent as string,
    byLabel: (label: string) => { const n = elements().find((x) => x.attributes['aria-label'] === label); assert.ok(n, `nothing labelled "${label}"`); return n; },
    byId: (id: string) => { const n = elements().find((x) => props(x)?.id === id); assert.ok(n, `nothing with id "${id}"`); return n; },
    button: (text: string) => { const n = elements().find((x) => x.nodeName === 'BUTTON' && (x.attributes['aria-label'] ?? x.textContent) === text); assert.ok(n, `no button "${text}"`); return n; },
    /** Puts text in a box the way typing does, for a box React keeps the text of. */
    async type(node: any, value: string) { node.value = value; await act(async () => props(node).onChange({ target: node, currentTarget: node })); },
  };
}

const wait = (ms: number) => act(async () => { await new Promise<void>((done) => setTimeout(done, ms)); });

// ── The edit form: an issue and a feature, saved with the button and with Enter ─────────────────────────────

for (const [kind, label, askFor, other] of [
  ['issue', 'Short title', 'Give the issue a title', 'problem'],
  ['feature', 'Feature name', 'Give the feature a name', 'description'],
] as const) {
  for (const [how, typed] of [['empty', ''], ['only spaces', '   ']]) {
    test(`${kind}: with the ${label} ${how}, Save and Enter write nothing, say no "Saved." and say why at the box`, async (t) => {
      const s = await server(t);
      const record = s.store.create({ kind, project_id: s.project.id, data: { name: 'Login is slow' } });
      const before = s.store.get(record.id);
      function Page() {
        const [entity, setEntity] = useState<Entity>(before);
        return createElement('div', null, createElement(ToastHost), createElement(EntityEditor, { entity, kind, projectId: s.project.id, onSaved: setEntity }));
      }
      const view = await mount(t, createElement(MemoryRouter, null, createElement(Page)));
      assert.ok(view.text().includes(label), `the form shows "${label}"`);
      const name = () => props(view.byId('f-name'));
      await view.type(view.byId('f-' + other), 'Typed, not saved yet.');
      await view.type(view.byId('f-name'), typed);

      assert.deepEqual(view.described(name()['aria-describedby']), [`${askFor}.`], 'at the box');
      assert.equal(name()['aria-invalid'], true);
      const save = () => props(view.button('Save'));
      assert.equal(save().disabled, true, 'Save is greyed out');
      assert.deepEqual(view.described(save()['aria-describedby']), [`${askFor}. Everything else can be left empty.`], 'and by Save');

      // Enter in a box sends the form itself, which is more than a greyed-out button lets anyone do.
      await act(async () => props(view.elements().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }));
      await view.settle();
      assert.deepEqual(s.sent, [], 'no change request is sent');
      assert.deepEqual(s.store.get(record.id), before, 'nothing is written');
      assert.doesNotMatch(view.text(), /Saved\./);
      assert.deepEqual(view.said('status'), []);
      assert.equal(name().value, typed, 'what was typed stays');
      assert.equal(props(view.byId('f-' + other)).value, 'Typed, not saved yet.');
    });
  }
}

// ── The picture window ───────────────────────────────────────────────────────────────────────────────────────

test('picture window: with the title erased Save is greyed out, says why at the box, and sends nothing', async (t) => {
  const s = await server(t);
  const shot = s.store.create({ kind: 'shot', project_id: s.project.id, data: { name: 'Login screen' } });
  let closed = 0;
  const view = await mount(t, createElement(MemoryRouter, null, createElement(ToastHost), createElement(Lightbox, { shot, parts: [], onClose: () => { closed++; } })));
  const title = () => props(view.byId('sh-title'));
  await view.type(view.byId('sh-title'), '  ');

  assert.equal(title()['aria-invalid'], true);
  assert.deepEqual(view.described(title()['aria-describedby']), ['Give the picture a title. An empty title is not saved.']);
  const save = props(view.button('Save'));
  assert.equal(save.disabled, true);
  assert.deepEqual(view.described(save['aria-describedby']), ['Give the picture a title. An empty title is not saved.']);

  await act(async () => { await save.onClick({}); }); // a press that gets through anyway does nothing
  await view.settle();
  assert.deepEqual(s.sent, []);
  assert.equal(closed, 0);
  assert.equal(s.store.get(shot.id).title, 'Login screen');
  assert.doesNotMatch(view.text(), /Saved\./);
  assert.deepEqual(view.said('status'), []);

  await view.type(view.byId('sh-title'), 'Login screen, new');
  assert.equal(title()['aria-invalid'], undefined);
  assert.doesNotMatch(view.text(), /Give the picture a title/);
  await act(async () => { await props(view.button('Save')).onClick({}); });
  await view.settle();
  assert.equal(s.store.get(shot.id).title, 'Login screen, new');
  assert.equal(closed, 1);
});

// ── The test checklist's name box, which saves by itself ─────────────────────────────────────────────────────

async function checklist(t: TestContext) {
  const s = await server(t);
  const qa = s.store.create({ kind: 'qa', project_id: s.project.id, data: { name: 'Login checks', notes: '', items: JSON.stringify([{ id: 'a', text: 'Opens', state: 'todo', note: '' }]) } });
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project: s.project } }), children: [{ path: '/qa', element: createElement(QaPage) }] }], { initialEntries: ['/qa'] });
  const view = await mount(t, createElement(RouterProvider, { router }, null));
  t.after(async () => { await act(async () => { await qaSaves.finish(qa.id); }); });
  return { s, qa, view };
}

test('checklist name: erasing it sends nothing, shows no "Saved", and says why at the box', async (t) => {
  const { s, qa, view } = await checklist(t);
  const name = () => view.byLabel('Checklist name');
  await view.type(name(), '');
  assert.equal(props(name())['aria-invalid'], true);
  assert.deepEqual(view.described(props(name())['aria-describedby']), ['Give the checklist a name. An empty name is not saved.']);
  await wait(900); // longer than the wait before a typed change is sent
  assert.deepEqual(s.sent, []);
  assert.equal(s.store.get(qa.id).title, 'Login checks');
  assert.doesNotMatch(view.text(), /Saved/);
  assert.equal(props(view.byLabel('Checklist name')).value, '');
});

test('checklist name: letters typed and then erased within the wait are never sent, and a new name is', async (t) => {
  const { s, qa, view } = await checklist(t);
  await view.type(view.byLabel('Checklist name'), 'Log');
  await view.type(view.byLabel('Checklist name'), '');
  await wait(900);
  assert.deepEqual(s.sent, [], 'the waiting "Log" was taken back');
  assert.equal(s.store.get(qa.id).title, 'Login checks');

  await view.type(view.byLabel('Checklist name'), 'Sign-in checks');
  assert.equal(props(view.byLabel('Checklist name'))['aria-invalid'], undefined);
  assert.doesNotMatch(view.text(), /Give the checklist a name/);
  await wait(900);
  await view.settle();
  assert.equal(s.store.get(qa.id).title, 'Sign-in checks');
  assert.match(view.text(), /Saved ✓/);
});

// ── The design page's name: the tab and the Rename box in the Page menu, saved when the box is left ──────────

async function designer(t: TestContext) {
  const s = await server(t);
  const part = s.store.create({ kind: 'part', project_id: s.project.id, data: { name: 'AirPods' } });
  const one = s.store.create({ kind: 'page', project_id: s.project.id, data: { name: 'One', part_id: part.id, elements: JSON.stringify([newEl('switch')]) } });
  const scope = { nodeId: part.id, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project: s.project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }] }], { initialEntries: ['/design'] });
  const view = await mount(t, createElement(RouterProvider, { router }));
  t.after(async () => { await act(async () => { await pageSaves.finish(one.id); }); });
  return { s, one, view };
}
const NEED = 'Give the page a name. An empty name is not saved, so the page keeps its name until you type one.';

test('page name: a tab left empty, by clicking away or pressing Enter, sends nothing and says why', async (t) => {
  const { s, one, view } = await designer(t);
  const tab = view.elements().find((n) => n.attributes.role === 'tab' && n.textContent === 'One');
  await act(async () => props(tab).onDoubleClick({}));
  const box = () => view.byLabel('Page name');
  box().value = '';
  await act(async () => props(box()).onKeyDown({ key: 'Enter', currentTarget: box(), target: box() })); // Enter does not leave the box
  assert.deepEqual(view.said('alert').filter((x) => x === NEED), [NEED]);
  assert.equal(props(box())['aria-invalid'], true);
  assert.deepEqual(view.described(props(box())['aria-describedby']), [NEED]);

  await act(async () => props(box()).onBlur({ currentTarget: box(), target: box() })); // clicking away
  await wait(100);
  assert.equal(view.byLabel('Page name'), box(), 'the box stays, so the name can be typed');
  assert.deepEqual(s.sent, []);
  assert.equal(s.store.get(one.id).title, 'One');
  assert.doesNotMatch(view.text(), /Saved\./);

  await act(async () => props(box()).onFocus({ currentTarget: { select() {} } })); // back into the box
  assert.ok(!view.text().includes(NEED), 'the message goes once the box is used again');
  box().value = 'Two';
  await act(async () => props(box()).onBlur({ currentTarget: box(), target: box() }));
  await act(async () => { assert.equal(await pageSaves.finish(one.id), true); });
  assert.equal(s.store.get(one.id).title, 'Two');
  assert.ok(!view.text().includes(NEED));
});

test('page name: the Rename box in the Page menu left empty sends nothing and says why under it', async (t) => {
  const { s, one, view } = await designer(t);
  await act(async () => props(view.button('Page ▾')).onClick({ currentTarget: null }));
  const box = () => view.byId('page-name');
  box().value = '';
  await act(async () => props(box()).onBlur({ currentTarget: box(), target: box() }));
  assert.deepEqual(view.described(props(box())['aria-describedby']), [NEED]);
  assert.equal(props(box())['aria-invalid'], true);
  await wait(100);
  assert.deepEqual(s.sent, []);
  assert.equal(s.store.get(one.id).title, 'One');
  assert.doesNotMatch(view.text(), /Saved\./);
});
