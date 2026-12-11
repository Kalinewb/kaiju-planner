// Typed text in the other forms (guided questions, quick add, briefs, pictures, QA and the rest) is not lost to
// leaving, reloading or a record changing underneath, and a QA edit still waiting to be saved is sent.
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { Fragment, act, createElement, useState } from 'react';
import type { ReactElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';
import ts from 'typescript';
import { parseItems } from '../shared/qa.ts';
import { blocksPage, createUnsaved, rebase, unsaved } from '../web/src/unsaved.ts';
import { assertBefore } from './text-order.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page to type in a form and press its buttons (as in unsaved.test.ts), which also notes event listeners.
type Listener = (e: unknown) => void;
const events = () => {
  const on = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, f: Listener) { if (!on.has(type)) on.set(type, new Set()); on.get(type)!.add(f); },
    removeEventListener(type: string, f: Listener) { on.get(type)?.delete(f); },
    fire(type: string, e: unknown = {}) { for (const f of [...(on.get(type) ?? [])]) f(e); },
  };
};
class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  contains(n: unknown) { return n === this || this.all().includes(n as Node_); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener(_type: string, _f: Listener) {} removeEventListener(_type: string, _f: Listener) {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
const pageEvents = events(), tab = events();
page.addEventListener = pageEvents.addEventListener; page.removeEventListener = pageEvents.removeEventListener;
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, ...tab }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const read = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');

let ids = 0;
const record = (kind: string, data: Record<string, string>, more: Record<string, unknown> = {}): any => ({
  id: `${kind}-${++ids}`, project_id: 'p1', kind, title: data.name ?? '', status: '', data, flags: {}, prov: {}, approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01T00:00:00.000Z', ...more,
});
const project = record('project', { name: 'Planner' }, { id: 'p1', project_id: null });

interface Sent { method: string; url: string; body: any; keepalive?: boolean }
/** A planner that keeps its records in memory, notes every change sent to it, and can be made to refuse. */
function planner(t: TestContext, records: any[] = []) {
  const real = globalThis.fetch;
  let clock = 0;
  const server = {
    records, sent: [] as Sent[], refuse: '',
    /** A change made somewhere else, for example by Claude Code. */
    change(id: string, data: Record<string, string>) {
      const e = records.find((r) => r.id === id);
      Object.assign(e, { data: { ...e.data, ...data }, updated_at: `2026-02-01T00:00:${String(++clock).padStart(2, '0')}.000Z` });
      e.title = e.data.name ?? e.title;
      return structuredClone(e);
    },
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = init.method!, body = init.body ? JSON.parse(String(init.body)) : undefined;
    const at = new URL(url, 'http://planner');
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method !== 'GET') server.sent.push({ method, url: at.pathname, body, keepalive: init.keepalive });
    if (method !== 'GET' && server.refuse) return reply({ error: server.refuse }, 400);
    const one = /^\/api\/entities\/([^/]+)(\/\w+)?$/.exec(at.pathname);
    const found = one && records.find((r) => r.id === one[1]);
    if (at.pathname === '/api/entities' && method === 'GET') return reply(records.filter((r) => !at.searchParams.get('kind') || r.kind === at.searchParams.get('kind')));
    if (at.pathname === '/api/entities') { const e = record(body.kind, body.data, { project_id: body.project_id ?? null, flags: body.flags ?? {} }); records.push(e); return reply(e); }
    if (one && !found) return reply({ error: 'Not found.' }, 404);
    if (one && !one[2]) {
      if (method === 'GET') return reply({ entity: found, revisions: [], referencedBy: [] });
      // Checks are refused as the real planner refuses them (server/store.ts).
      if (found.kind === 'qa' && body.data.items !== undefined) try { parseItems(body.data.items); } catch (x) { return reply({ error: (x as Error).message }, 400); }
      return reply(server.change(found.id, body.data));
    }
    if (one?.[2] === '/status') { found.status = body.status; return reply(server.change(found.id, {})); }
    if (one?.[2] === '/brief') return reply({ markdown: '# Brief', complete: true, questions: [] });
    if (at.pathname === '/api/ai/status') return reply({ enabled: true, hasKey: true, keyHint: '', model: 'm', models: ['m'] });
    if (at.pathname === '/api/ai/chat') return reply({ reply: 'Tell me more.', proposals: [] });
    return reply([]);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return server;
}

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => { await act(async () => unsaved.pending()?.stay()); for (const unmount of mounted.splice(0)) await unmount(); });

const wait = (ms = 20) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
/** Waits until `done` is true, then lets the screen settle. Gives up after about 5 s and says what never came. */
async function until(done: () => unknown, missing: string) {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Gave up after 5 s waiting for ${missing}.`);
    await wait();
  }
  await wait();
}
const { mutations } = await load('api.ts');
let readAgainAt = 0;
mutations.subs.add(() => { readAgainAt = mutations.n; });
/** Lets a change reach the lists on screen: they are read again a moment after it. */
const reread = () => until(() => readAgainAt === mutations.n, 'the lists to be read again');
/** The app's own checklist saves, to see what is still waiting to be sent. */
const saves = async () => (await load('page-saves.ts')).qaSaves;

/**
 * Draws one page at an address and gives ways to use it. `routes` replaces the usual addresses; `guard` puts the app's
 * own LeaveGuard on the page, so its question ("Discard changes") is answered as a person would.
 */
async function draw(element: ReactElement, at = '/p/p1/here', context: object = { project, reload() {} }, { routes, guard = false }: { routes?: RouteObject[]; guard?: boolean } = {}) {
  const { createRoot } = await import('react-dom/client');
  const { LeaveGuard } = await load('leave-guard.tsx');
  const top = guard ? createElement(Fragment, null, createElement(Outlet, { context }), createElement(LeaveGuard)) : createElement(Outlet, { context });
  const router = createMemoryRouter([{ path: '/', element: top, children: routes ?? [{ path: 'p/:pid/features/:fid', element }, { path: 'p/:pid/here', element }, { path: '*', element: null }] }], { initialEntries: [at] });
  if (!guard) router.getBlocker('leave', blocksPage);
  const box = page.createElement('div');
  const root = createRoot(box);
  let on = true;
  const unmount = async () => { if (on) { on = false; await act(async () => root.unmount()); router.dispose(); } };
  mounted.push(unmount);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await wait();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  const field = (name: string) => find((n) => n.attributes.id === name || n.attributes['aria-label'] === name, name);
  const button = (label: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent === label, label);
  const event = { preventDefault() {}, stopPropagation() {} };
  return {
    router, unmount, field, button,
    text: () => box.textContent as string,
    has: (label: string) => all().some((n) => n.nodeName === 'BUTTON' && n.textContent === label),
    value: (name: string) => props(field(name)).value as string, // what the field shows
    type: (name: string, value: string) => act(async () => props(field(name)).onChange({ target: { value } })),
    press: async (label: string) => { await act(async () => props(button(label)).onClick?.(event)); await wait(); },
    click: async (what: (n: any) => boolean) => { await act(async () => props(find(what, 'thing to click')).onClick(event)); await wait(); },
    submit: async (name?: string) => { await act(async () => props(find((n) => n.nodeName === 'FORM' && (!name || n.contains(field(name))), 'form')).onSubmit(event)); await wait(); },
    answer: async (how: 'stay' | 'leave') => { assert.ok(unsaved.pending(), 'no question was asked'); await act(async () => unsaved.pending()![how]()); await wait(); },
  };
}

/** Whether closing or reloading the tab now would ask. */
const asks = () => unsaved.mustAsk({ by: 'leaving the app' });

test('rebase: untouched fields take the newer text, typed ones are kept and reported when both changed', () => {
  const r = rebase({ a: '1', b: '1', c: '1', d: '1' }, { a: 'mine', b: '1', c: 'mine', d: 'same' }, { a: '1', b: 'theirs', c: 'theirs', d: 'same', e: 'new' });
  assert.deepEqual(r, { values: { a: 'mine', b: 'theirs', c: 'mine', d: 'same', e: 'new' }, clashed: ['c'] });
  assert.deepEqual(rebase({ f: 'clarify' }, {}, { f: 'clarify' }), { values: {}, clashed: [] });
  assert.deepEqual(rebase({}, { p: 'Not set' }, { p: 'High' }, { p: 'Not set' }).values, { p: 'High' });
});

test('new project questions: typed answers ask before leaving; undoing them does not', async (t) => {
  planner(t);
  const { NewProject } = await load('pages-projects.tsx');
  const form = await draw(createElement(NewProject));
  assert.equal(asks(), false);
  await form.type('q', 'Garden app');
  assert.equal(asks(), true);
  await act(() => form.router.navigate('/projects'));
  assert.equal(form.router.state.location.pathname, '/p/p1/here');
  await act(async () => form.router.state.blockers.get('leave')!.reset!());
  await form.type('q', '');
  assert.equal(asks(), false);
});

test('new project questions: finishing saves and moves on without a question', async (t) => {
  const server = planner(t);
  const { NewProject } = await load('pages-projects.tsx');
  const form = await draw(createElement(NewProject));
  await form.type('q', 'Garden app');
  await form.press('Next');
  assert.equal(asks(), true);
  server.refuse = 'Try later.';
  await form.press('Save and finish later');
  assert.equal(asks(), true); // not saved, so still asked about
  server.refuse = '';
  await form.press('Save and finish later');
  assert.match(form.router.state.location.pathname, /\/definition$/);
});

test('new feature questions: asks until saved, and again after more typing', async (t) => {
  const server = planner(t);
  const { FeatureWizard } = await load('features.tsx');
  const form = await draw(createElement(FeatureWizard));
  assert.equal(asks(), false);
  await form.type('name', 'Dark mode');
  assert.equal(asks(), true);
  await form.press('Next');
  assert.equal(server.sent.length, 1);
  assert.equal(asks(), false);
  await form.type('problem', 'Bright at night');
  assert.equal(asks(), true);
  await form.press('Save and finish later');
  assert.match(form.router.state.location.pathname, /\/features\/feature-/);
});

test('quick add: a typed title asks before leaving until it is added', async (t) => {
  planner(t);
  const { QuickAdd } = await load('quickadd.tsx');
  const form = await draw(createElement(QuickAdd));
  await form.type('New idea title', 'Search');
  assert.equal(asks(), true);
  await form.submit();
  assert.equal(asks(), false);
});

test('quick add window: asks while it is open with a title, not once it is closed', async (t) => {
  planner(t);
  const { QuickAddDialog } = await load('quickadd.tsx');
  function Host() {
    const [open, setOpen] = useState(true);
    return createElement('div', null, createElement('button', { onClick: () => setOpen(true) }, 'Open it'), createElement(QuickAddDialog, { open, onClose: () => setOpen(false) }));
  }
  const form = await draw(createElement(Host));
  await form.type('Title', 'Search');
  assert.equal(asks(), true);
  await form.press('Cancel');
  assert.equal(asks(), false);
  await form.press('Open it');
  assert.equal(form.value('Title'), 'Search');
  assert.equal(asks(), true);
  await form.submit();
  assert.equal(asks(), false);
});

test('assistant: a typed message asks before leaving; sending clears it, a failed send keeps asking', async (t) => {
  const server = planner(t);
  const { Assistant } = await load('assistant.tsx');
  const form = await draw(createElement(Assistant));
  await form.type('Your message', 'I want reminders');
  assert.equal(asks(), true);
  server.refuse = 'The assistant is busy.';
  await form.submit();
  assert.equal(form.value('Your message'), 'I want reminders');
  assert.equal(asks(), true);
  server.refuse = '';
  await form.submit();
  assert.equal(asks(), false);
});

test('roadmap: a task typed under a phase asks before leaving until it is added', async (t) => {
  planner(t, [record('phase', { name: 'Foundation' })]);
  const { Roadmap } = await load('planning.tsx');
  const form = await draw(createElement(Roadmap));
  await form.type('Add a task to Foundation', 'Set up');
  assert.equal(asks(), true);
  await form.submit('Add a task to Foundation');
  assert.equal(asks(), false);
});

test('feature page: a typed task name and an edited brief ask, and replacing the brief asks first', async (t) => {
  const feature = record('feature', { name: 'Dark mode' }, { approved: { name: 'Dark mode' }, status: 'Approved' });
  planner(t, [feature]);
  const { FeatureDetail } = await load('features.tsx');
  const form = await draw(createElement(FeatureDetail), `/p/p1/features/${feature.id}`);
  assert.equal(asks(), false);
  await form.type('New task name', 'Pick colours');
  assert.equal(asks(), true);
  await form.submit('New task name');
  await reread();
  assert.equal(asks(), false);

  await form.press('Generate brief');
  assert.equal(asks(), false); // nothing typed yet
  await form.type('brief-text', '# Brief\nAlso on phones');
  assert.equal(asks(), true);
  await form.press('Regenerate (discards edits)');
  await form.answer('stay');
  assert.equal(form.value('brief-text'), '# Brief\nAlso on phones');
  await form.press('Save draft');
  await reread();
  assert.equal(asks(), false);
  await form.type('brief-text', 'Changed again');
  await form.press('Open');
  await form.answer('leave');
  assert.equal(form.value('brief-text'), '# Brief\nAlso on phones');
  assert.equal(asks(), false);
});

test('feature page: a change made somewhere else does not replace the form being typed in', async (t) => {
  const feature = record('feature', { name: 'Dark mode', description: 'Old', problem: 'Old' });
  const server = planner(t, [feature]);
  const { FeatureDetail } = await load('features.tsx');
  const { api } = await load('api.ts');
  const form = await draw(createElement(FeatureDetail), `/p/p1/features/${feature.id}`);
  await form.type('f-description', 'Typed here');
  const before = form.field('f-description');
  server.change(feature.id, { description: 'Written elsewhere', problem: 'Newer problem' });
  await act(() => api.create({ kind: 'task', project_id: 'p1', data: { name: 'Anything' } })); // any change reads the page again
  await reread();
  assert.equal(form.field('f-description'), before);
  assert.equal(form.value('f-description'), 'Typed here');
  assert.equal(form.value('f-problem'), 'Newer problem');
  assert.match(form.text(), /Also changed somewhere else while you were editing: [^.]+\. What you typed is still here/);
  assert.equal(asks(), true);

  await form.press('Show the newer version');
  await form.answer('stay');
  assert.equal(form.value('f-description'), 'Typed here');
  await form.submit('f-description');
  await reread();
  const saved = server.records.find((r) => r.id === feature.id)!.data;
  assert.deepEqual([saved.description, saved.problem], ['Typed here', 'Newer problem']);
  assert.doesNotMatch(form.text(), /Also changed somewhere else/);
  assert.equal(asks(), false);
});

test('record form: "Show the newer version" replaces typed text only after asking; a status change keeps it without asking', async (t) => {
  const task = record('task', { name: 'Paint', description: 'Old' }, { status: 'Planned' });
  const server = planner(t, [task]);
  const { EntityEditor } = await load('EntityEditor.tsx');
  function Host() {
    const [e, setE] = useState<any>(structuredClone(task));
    return createElement('div', null, createElement('button', { onClick: () => setE(server.change(task.id, { description: 'Newer' })) }, 'Elsewhere'), createElement(EntityEditor, { entity: e, kind: 'task', projectId: 'p1', onSaved: setE }));
  }
  const form = await draw(createElement(Host));
  await form.type('f-description', 'Mine');
  await form.press('Elsewhere');
  await form.press('Show the newer version');
  await form.answer('leave');
  assert.equal(form.value('f-description'), 'Newer');
  assert.equal(asks(), false);

  await form.type('f-description', 'Mine again');
  const status = () => form.field(`status-${task.id}`);
  const choose = (value: string) => act(async () => status()[Object.keys(status()).find((k) => k.startsWith('__reactProps'))!].onChange({ target: { value } }));
  await choose('In progress');
  assert.equal(unsaved.pending(), null); // no question appears
  assert.equal(server.records[0].status, 'In progress');
  assert.equal(form.value('f-description'), 'Mine again');
  assert.equal(server.records[0].data.description, 'Newer'); // the typed text is not sent

  await form.type('New comment', 'Not added');
  await form.type('f-description', 'Saved text');
  await form.submit('f-description');
  await form.answer('leave'); // “Discard comment and save”
  assert.equal(form.value('New comment'), '');
  assert.equal(form.value('f-description'), 'Saved text');
  assert.equal(asks(), false);
});

test('feature page: deleted somewhere else, typed text stays on screen with what to do', async (t) => {
  const feature = record('feature', { name: 'Dark mode' });
  const server = planner(t, [feature]);
  const { FeatureDetail } = await load('features.tsx');
  const { api } = await load('api.ts');
  const form = await draw(createElement(FeatureDetail), `/p/p1/features/${feature.id}`);
  await form.type('f-description', 'Keep me');
  server.records.splice(0, 1);
  await act(() => api.create({ kind: 'task', project_id: 'p1', data: { name: 'Anything' } }));
  await reread();
  assert.equal(form.value('f-description'), 'Keep me');
  assert.match(form.text(), /deleted somewhere else.*Copy any text you want to keep/);
});

test('project pages: a project deleted somewhere else keeps a form with typed text', async (t) => {
  planner(t);
  const { ProjectGate } = await load('App.tsx');
  const { QuickAdd } = await load('quickadd.tsx');
  const { createRoot } = await import('react-dom/client');
  let remove = () => {};
  function Gate() {
    const [status, setStatus] = useState<number | undefined>(); remove = () => setStatus(404);
    return createElement(Outlet, { context: { project, reload() {}, error: null, errorStatus: status } });
  }
  const router = createMemoryRouter([{ path: '/', element: createElement(Gate), children: [{ path: 'p/:pid', element: createElement(ProjectGate), children: [{ index: true, element: createElement(QuickAdd) }] }] }], { initialEntries: ['/p/p1'] });
  const box = page.createElement('div'); const root = createRoot(box);
  mounted.push(async () => { await act(async () => root.unmount()); router.dispose(); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const input = () => box.all().find((n: any) => n.attributes['aria-label'] === 'New idea title');
  await act(async () => input()[Object.keys(input()).find((k) => k.startsWith('__reactProps'))!].onChange({ target: { value: 'Keep me' } }));
  await act(async () => remove());
  assert.equal(input().value, 'Keep me');
  assert.match(box.textContent, /This project was deleted somewhere else/);
});

test('picture details: closing, Escape and a click outside ask about unsaved text; saving does not', async (t) => {
  const shot = record('shot', { name: 'Home screen' });
  planner(t, [shot]);
  const { LooksPage } = await load('looks.tsx');
  const form = await draw(createElement(LooksPage));
  const openIt = () => form.click((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Home screen'));
  await openIt();
  assert.equal(asks(), false);
  await form.type('sh-cap', 'The header is cut off');
  assert.equal(asks(), true);
  await form.press('Close');
  await form.answer('stay');
  assert.equal(form.value('sh-cap'), 'The header is cut off');
  let stopped = false;
  await act(async () => tab.fire('keydown', { key: 'Escape', stopPropagation() { stopped = true; } }));
  assert.equal(stopped, true);
  await form.answer('stay');
  await form.click((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === 'Home screen');
  await form.answer('leave');
  assert.equal(asks(), false);
  assert.ok(!form.has('Close'));
  await openIt();
  await form.type('sh-cap', 'Saved words');
  await form.press('Save');
  assert.equal(unsaved.pending(), null);
  assert.equal(asks(), false);
});

const checklist = (name: string) => record('qa', { name, items: '[]', notes: '' });

test('QA: a typed name for a new checklist asks before it is replaced or cancelled', async (t) => {
  planner(t, [checklist('Login')]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  await form.press('New checklist');
  await form.type('qa-name', 'Payments');
  assert.equal(asks(), true);
  await form.press('Cancel');
  await form.answer('stay');
  await form.click((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Login'));
  await form.answer('stay');
  assert.equal(form.value('qa-name'), 'Payments');
  await form.press('Create checklist');
  assert.equal(unsaved.pending(), null);
  assert.equal(asks(), false);
});

test('QA: with no checklists yet there is one new checklist form, not two', async (t) => {
  planner(t);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  await form.press('New checklist');
  assert.equal(form.text().split('Start from').length - 1, 1);
});

test('QA: a check being typed asks before another checklist replaces it', async (t) => {
  planner(t, [checklist('First'), checklist('Second')]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  const open = (name: string) => form.click((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
  await form.type('Add a check', 'Log in with a wrong password');
  assert.equal(asks(), true);
  await open('First'); // already on screen: nothing to lose
  assert.equal(unsaved.pending(), null);
  await open('Second');
  await form.answer('stay');
  assert.equal(form.value('Add a check'), 'Log in with a wrong password');
  await open('Second');
  await form.answer('leave');
  assert.equal(form.value('Checklist name'), 'Second');
  assert.equal(asks(), false);
});

test('QA: leaving within the save delay sends every waiting edit at once', async (t) => {
  const list = checklist('Login');
  const server = planner(t, [list]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  await form.type('Checklist name', 'Sign in');
  await form.type('Notes', 'Use the test account');
  assert.equal(server.sent.length, 0);
  assert.match(form.text(), /Saving…/);
  await form.unmount();
  await wait();
  assert.deepEqual(server.sent, [{ method: 'PATCH', url: `/api/entities/${list.id}`, body: { data: { name: 'Sign in', notes: 'Use the test account' } }, keepalive: true }]);
});

for (const [how, on, event] of [['closing or reloading the tab', tab, 'beforeunload'], ['the page being put away', tab, 'pagehide'], ['switching to another app', pageEvents, 'visibilitychange']] as const) {
  test(`QA: ${how} sends a waiting edit without waiting for the delay`, async (t) => {
    const server = planner(t, [checklist('Login')]);
    const { QaPage } = await load('qa.tsx');
    const { qaSaves } = await load('page-saves.ts');
    const form = await draw(createElement(QaPage));
    await form.type('Notes', 'Almost lost');
    assert.equal(qaSaves.mustAsk(), true);
    await act(async () => on.fire(event));
    assert.deepEqual(server.sent.map((s) => s.body.data), [{ notes: 'Almost lost' }]);
    await wait();
    assert.equal(qaSaves.mustAsk(), false);
    assert.match(form.text(), /Saved ✓/);
  });
}

test('QA: switching checklists and back shows what was just typed', async (t) => {
  planner(t, [checklist('First'), checklist('Second')]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  const open = (name: string) => form.click((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
  await form.type('Notes', 'Kept');
  await open('Second');
  await open('First');
  assert.equal(form.value('Notes'), 'Kept');
});

test('QA: a save that fails keeps the edit, says what to do, and Try again sends it', async (t) => {
  const server = planner(t, [checklist('Login')]);
  const { QaPage } = await load('qa.tsx');
  const { qaSaves } = await load('page-saves.ts');
  const form = await draw(createElement(QaPage));
  server.refuse = 'The disk is full.';
  await form.type('Notes', 'Important');
  await until(() => form.text().includes('is not saved yet'), 'the “not saved yet” message');
  assert.match(form.text(), /“Login” is not saved yet\. Keep this tab open and press “Try again”\. What went wrong: The disk is full\./);
  assert.equal(qaSaves.mustAsk(), true);
  server.refuse = '';
  await form.press('Try again');
  assert.deepEqual(server.sent.at(-1)!.body.data, { notes: 'Important' });
  assert.equal(qaSaves.mustAsk(), false);
  assert.doesNotMatch(form.text(), /not saved yet/);
});

test('QA: a waiting edit is saved before a new run resets the checks', async (t) => {
  const list = record('qa', { name: 'Run', items: JSON.stringify([{ id: 'i1', text: 'Opens', state: 'todo', note: '' }]) });
  const server = planner(t, [list]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  await form.click((n) => n.attributes['aria-label'] === 'Pass');
  await form.press('Save and start a new run');
  await form.press('Save and reset');
  const waiting = await saves();
  await until(() => server.sent.length >= 2 && !waiting.mustAsk(), 'the waiting edit and the reset to be saved');
  assert.deepEqual(server.sent.map((s) => JSON.parse(s.body.data.items)[0].state), ['pass', 'todo']);
});

test('QA: a failure on a checklist that is not on screen is announced', async () => {
  const { createPageSaves } = await load('page-saves.ts');
  let told = 0;
  const saves = createPageSaves(async () => { throw new Error('No connection.'); }, () => { told++; });
  saves.subscribe(() => {}, 'shown');
  saves.save('shown', { data: { notes: 'a' } });
  await saves.finish('shown');
  assert.equal(told, 0);
  saves.save('other', { data: { notes: 'b' } });
  await saves.finish('other');
  assert.equal(told, 1);
});

const checks = (...texts: string[]) => JSON.stringify(texts.map((text, i) => ({ id: `i${i}`, text, state: 'todo', note: `note ${i}` })));
const storedChecks = (r: any) => JSON.parse(r.data.items).map((i: any) => i.text);

for (const [when, refused] of [['after the refusal', true], ['before the refusal arrives', false]] as const) {
  test(`QA: a check that cannot be saved keeps every check on screen, coming back ${when}`, async (t) => {
    const first = record('qa', { name: 'First', items: checks('Opens', 'Closes'), notes: '' });
    const server = planner(t, [first, checklist('Second')]);
    const { QaPage } = await load('qa.tsx');
    const form = await draw(createElement(QaPage));
    const open = (name: string) => form.click((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
    await form.type('Check', ''); // cleared, to type it again
    const waiting = await saves();
    if (refused) await until(() => waiting.state(first.id) === 'error', 'the empty check to be refused');
    await open('Second');
    await wait();
    await open('First');
    assert.doesNotMatch(form.text(), /No checks yet/);
    assert.equal(form.value('Check'), '');
    assert.match(form.text(), /2 checks/);
    assert.match(form.text(), /Check 1 needs some text/);
    await form.type('Add a check', 'Saves');
    await form.submit('Add a check');
    await until(() => server.sent.at(-1)?.body.data.items?.includes('Saves') && waiting.state(first.id) === 'error', 'the added check to be sent and refused');
    assert.deepEqual(storedChecks(first), ['Opens', 'Closes']); // refused, so nothing was replaced
    assert.match(form.text(), /Check 1 needs some text/);
    await form.type('Check', 'Opens again');
    await until(() => storedChecks(first)[0] === 'Opens again' && !waiting.mustAsk(), 'the retyped check to be saved');
    assert.deepEqual(storedChecks(first), ['Opens again', 'Closes', 'Saves']);
    const { qaSaves } = await load('page-saves.ts');
    assert.equal(qaSaves.mustAsk(), false);
  });
}

test('QA: delete and saving a run say what did not happen while a change cannot be saved', async (t) => {
  const list = record('qa', { name: 'Login', items: checks('Opens', 'Closes'), notes: '' });
  const server = planner(t, [list]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  const confirmDelete = async () => { await form.press('Delete'); let seen = 0; await form.click((n) => n.nodeName === 'BUTTON' && n.textContent === 'Delete' && ++seen === 2); };
  await form.type('Check', '');
  await confirmDelete();
  assert.match(form.text(), /The checklist was not deleted, because your latest change to this checklist is not saved\..*“Delete” again/);
  // A run holds the same checks, so it is refused for the same reason, and the message says what to do.
  await form.press('Save this run');
  assert.match(form.text(), /Could not save this run\. Your checks are still here\. Check 1 needs some text\. Fix that, then try again\./);
  await form.press('Save and start a new run');
  await form.press('Save and reset');
  assert.match(form.text(), /Could not save this run, so the checklist was not reset\. Check 1 needs some text\./);
  assert.equal(server.sent.filter((s) => s.method === 'DELETE').length, 0);
  assert.ok(!list.data.runs, 'no run is stored while a check is empty');
  await form.type('Check', 'Opens');
  assert.doesNotMatch(form.text(), /was not saved, because/);
  await confirmDelete();
  assert.equal(server.sent.at(-1)!.method, 'DELETE');
});

test('QA: a run that cannot be saved is not shown as reset, and says so', async (t) => {
  const list = record('qa', { name: 'Run', items: checks('Opens'), notes: '' });
  const server = planner(t, [list]);
  const { QaPage } = await load('qa.tsx');
  const form = await draw(createElement(QaPage));
  server.refuse = 'The disk is full.';
  await form.press('Save and start a new run');
  await form.press('Save and reset');
  assert.match(form.text(), /Could not save this run, so the checklist was not reset\. The disk is full\. Fix that, then try again\./);
});

test('QA: a first checklist appearing from elsewhere keeps the typed name of a new one', async (t) => {
  const server = planner(t);
  const { QaPage } = await load('qa.tsx');
  const { api } = await load('api.ts');
  const form = await draw(createElement(QaPage));
  await form.press('New checklist');
  await form.type('qa-name', 'Payments');
  server.records.push(checklist('Made by Claude'));
  await act(() => api.create({ kind: 'task', project_id: 'p1', data: { name: 'Anything' } }));
  await reread();
  assert.match(form.text(), /Made by Claude/);
  assert.equal(form.value('qa-name'), 'Payments');
  assert.equal(asks(), true);
});

test('side panel: a record changed elsewhere reaches the open form, and a deleted one stays as last read', async (t) => {
  const decision = record('decision', { name: 'Database', question: 'Which one?' });
  const server = planner(t, [decision]);
  const { Collection } = await load('pages-misc.tsx');
  const { api } = await load('api.ts');
  const form = await draw(createElement(Collection, { kind: 'decision' }));
  const elsewhere = async (change: () => void) => { change(); await act(() => api.create({ kind: 'task', project_id: 'p1', data: { name: 'Anything' } })); await reread(); };
  await form.click((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Database'));
  await form.type('f-name', 'My title');
  await elsewhere(() => server.change(decision.id, { name: 'Their title', question: 'Their question' }));
  assert.equal(form.value('f-name'), 'My title');
  assert.equal(form.value('f-question'), 'Their question');
  assert.match(form.text(), /Also changed somewhere else while you were editing: /);
  await elsewhere(() => server.records.splice(server.records.indexOf(decision), 1));
  assert.equal(form.value('f-name'), 'My title');
  assert.equal(form.value('f-question'), 'Their question');
});

test('every side panel hands its form the record as last read', () => {
  for (const file of ['issues.tsx', 'pages-misc.tsx', 'planning.tsx', 'structure.tsx']) {
    const source = read(file);
    for (const form of source.match(/<EntityEditor [^\n]*entity=\{[^}]*\}/g)!) {
      const name = /entity=\{(\w+)\}/.exec(form)?.[1];
      assert.ok(name && new RegExp(`const ${name} = useNewest\\(`).test(source), `${file}: ${form}`);
    }
  }
});

test('the app warns before the tab closes on an unsaved checklist, and shows the question above open windows', () => {
  const guard = read('leave-guard.tsx');
  assert.match(guard, /warnBeforeUnload\(window, qaSaves\)/);
  assert.match(guard, /relative z-\[70\]/);
});

test('the leave question comes after the page content, so Tab stays in it over Quick add or a picture', () => {
  // Confirm gives Tab to the last question or box on the page; Quick add and pictures are drawn inside <main>.
  const app = read('App.tsx');
  assert.equal(app.match(/<LeaveGuard /g)!.length, 1);
  assertBefore(app, '</main>', '<LeaveGuard ', 'a window inside the page would take Tab from the question');
});

test('no record form is thrown away and redrawn because its record changed', () => {
  for (const file of ['features.tsx', 'issues.tsx', 'pages-misc.tsx', 'pages-projects.tsx', 'planning.tsx', 'structure.tsx']) {
    const forms = read(file).match(/<EntityEditor [^\n]*/g)!;
    for (const form of forms) assert.doesNotMatch(form, /key=\{[^}]*updated_at/, file);
  }
});

// "Discard changes" must really discard, also in a form that stays on screen when only the address changes:
// the pages of one component and the next are drawn by the same components, and Quick add stays over every page.

test('discarding empties a form that stays on screen and closes its panel, so nothing asks again', () => {
  const changes = createUnsaved();
  let emptied = 0, closed = 0;
  const kept = { panel: null, dirty: true, discard: () => { emptied++; } };
  const inPanel = { panel: { close: () => { closed++; } }, dirty: true };
  const clean = { panel: null, dirty: false, discard: () => { emptied += 10; } };
  for (const f of [kept, inPanel, clean]) changes.add(f);
  changes.closeEdited();
  assert.deepEqual([emptied, closed], [1, 1]);
  assert.equal(changes.mustAsk({ by: 'leaving the app' }), false);
});

const partA = record('part', { name: 'Seeds' }, { id: 'a' }), partB = record('part', { name: 'Watering' }, { id: 'b' });
/** The pages of one component, as the app has them, with the app's own question before a page is left. */
async function drawComponent(at: string) {
  const { NodeLayout, NodeOverview } = await load('structure.tsx');
  const { FeaturesPage } = await load('features.tsx');
  const { QaPage } = await load('qa.tsx');
  const { Roadmap } = await load('planning.tsx');
  const routes: RouteObject[] = [{ path: 'p/:pid/n/:nid', element: createElement(NodeLayout), children: [
    { index: true, element: createElement(NodeOverview) }, { path: 'features', element: createElement(FeaturesPage) },
    { path: 'qa', element: createElement(QaPage) }, { path: 'roadmap', element: createElement(Roadmap) }] }, { path: '*', element: null }];
  const form = await draw(createElement('div'), at, undefined, { routes, guard: true });
  const go = async (to: string) => { await act(() => form.router.navigate(to)); await wait(); };
  const where = () => form.router.state.location.pathname;
  return { ...form, go, where };
}
const created = (server: { sent: Sent[] }) => server.sent.filter((s) => s.method === 'POST' && s.url === '/api/entities').map((s) => ({ kind: s.body.kind, ...s.body.data }));

for (const [name, tab] of [['component overview', ''], ['features page', '/features']] as const) {
  test(`quick add on a ${name}: "Discard changes" on the way to another component empties it, and it adds under the new one`, async (t) => {
    const server = planner(t, [partA, partB]);
    const form = await drawComponent(`/p/p1/n/a${tab}`);
    await form.type('New idea title', 'Seed calendar');
    await form.go(`/p/p1/n/b${tab}`);
    assert.equal(form.where(), `/p/p1/n/a${tab}`); // held back by the question
    await form.press('Discard changes');
    assert.equal(form.where(), `/p/p1/n/b${tab}`);
    assert.equal(form.value('New idea title'), '');
    assert.equal(asks(), false);
    await form.go(`/p/p1/n/a${tab}`);
    assert.equal(unsaved.pending(), null);
    assert.equal(form.where(), `/p/p1/n/a${tab}`);
    await form.go(`/p/p1/n/b${tab}`);
    await form.type('New idea title', 'Rain sensor');
    await form.submit('New idea title');
    assert.deepEqual(created(server), [{ kind: 'feature', name: 'Rain sensor', part_id: 'b' }]);
  });
}

test('QA: "Discard changes" on the way to another component empties a new checklist, and Create files it under the new one', async (t) => {
  const server = planner(t, [partA, partB]);
  const form = await drawComponent('/p/p1/n/a/qa');
  await form.press('New checklist');
  await form.type('qa-name', 'Seed checks');
  await form.go('/p/p1/n/b/qa');
  assert.equal(form.where(), '/p/p1/n/a/qa');
  await form.press('Discard changes');
  assert.equal(form.where(), '/p/p1/n/b/qa');
  assert.equal(form.has('Create checklist') ? form.value('qa-name') : '', '');
  assert.equal(asks(), false);
  await form.go('/p/p1/n/a/qa');
  assert.equal(unsaved.pending(), null);
  assert.equal(form.where(), '/p/p1/n/a/qa');
  await form.go('/p/p1/n/b/qa');
  if (!form.has('Create checklist')) await form.press('New checklist');
  await form.press('Create checklist');
  assert.deepEqual(created(server).map((c) => [c.kind, c.part_id]), [['qa', 'b']]);
});

test('QA: a new checklist left empty is never filed under the component that was left', async (t) => {
  const server = planner(t, [partA, partB]);
  const form = await drawComponent('/p/p1/n/a/qa');
  await form.press('New checklist');
  await form.go('/p/p1/n/b/qa');
  assert.equal(form.where(), '/p/p1/n/b/qa'); // nothing typed, nothing asked
  if (!form.has('Create checklist')) await form.press('New checklist');
  await form.press('Create checklist');
  assert.deepEqual(created(server).map((c) => [c.kind, c.part_id]), [['qa', 'b']]);
});

test('roadmap: "Discard changes" on the way to another component drops a task typed under a phase, so nothing asks again', async (t) => {
  planner(t, [partA, partB, record('phase', { name: 'Foundation', part_id: 'a' })]);
  const form = await drawComponent('/p/p1/n/a/roadmap');
  await form.type('Add a task to Foundation', 'Set up beds');
  await form.go('/p/p1/n/b/roadmap');
  assert.equal(form.where(), '/p/p1/n/a/roadmap');
  await form.press('Discard changes');
  assert.equal(form.where(), '/p/p1/n/b/roadmap');
  assert.equal(asks(), false);
  await form.go('/p/p1/n/a/roadmap');
  assert.equal(unsaved.pending(), null);
  assert.equal(form.value('Add a task to Foundation'), '');
});

test('quick add window: "Discard changes" when a page is left closes it and empties the title', async (t) => {
  planner(t);
  const { QuickAddDialog } = await load('quickadd.tsx');
  function Host() {
    const [open, setOpen] = useState(true);
    return createElement('div', null, createElement('button', { onClick: () => setOpen(true) }, 'Open it'), createElement(QuickAddDialog, { open, onClose: () => setOpen(false) }));
  }
  const form = await draw(createElement('div'), '/p/p1/here', undefined, { routes: [{ path: '*', element: createElement(Host) }], guard: true });
  await form.type('Title', 'Search');
  await act(() => form.router.navigate('/p/p1/elsewhere')); // the Back button, say: the window stays over every page
  await wait();
  await form.press('Discard changes');
  assert.equal(form.router.state.location.pathname, '/p/p1/elsewhere');
  assert.equal(form.text().includes('Add idea'), false); // closed
  assert.equal(asks(), false);
  await form.press('Open it');
  assert.equal(form.value('Title'), '');
});
