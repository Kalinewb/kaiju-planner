// “Report issue” takes a while on a slow connection. What is ticked or typed meanwhile must stay.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { HttpError, Store } from '../server/store.ts';
import { parseItems } from '../shared/qa.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into and for its buttons to be pressed.
const scrolled: unknown[] = [];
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
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} focus() {}
  scrollIntoView() { scrolled.push(this); }
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);

const CHECKS = [
  { id: 'a', text: 'Opens', state: 'todo', note: '' },
  { id: 'b', text: 'Saves', state: 'fail', note: 'Nothing happened' },
  { id: 'c', text: 'Closes', state: 'fail', note: '' },
];
type Check = { id: string; text: string; state: string; note: string };

/** Draws the QA page with two checklists. A new issue is answered only once \`answer\` is called. */
async function show(t: TestContext, checks: object[] = CHECKS) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (name: string, checks: object[]) => store.create({ kind: 'qa', project_id: project.id, data: { name, items: JSON.stringify(checks) } });
  const qa = make('Release check', checks);
  const other = make('Second check', [{ id: 'z', text: 'Rings', state: 'todo', note: '' }]);

  const net = { posts: 0, offline: false, noReading: false };
  let held: (() => void)[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    try {
      if (init.method === 'POST') {
        assert.equal(path, '/api/entities');
        net.posts++;
        await new Promise<void>((done) => held.push(done));
        if (net.offline) throw new TypeError('fetch failed');
        return reply(store.create(JSON.parse(String(init.body))), 201);
      }
      const id = path.split('/')[3];
      if (init.method === 'PATCH') return reply(store.update(id, JSON.parse(String(init.body))));
      if (id) { if (net.noReading) throw new TypeError('fetch failed'); return reply({ entity: store.get(id) }); }
      return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    } catch (e) { if (e instanceof HttpError) return reply({ error: e.message }, e.status); throw e; }
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { held.forEach((f) => f()); root.unmount(); }); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // toasts, reloads and the autosave wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  /** Draws the app, with the QA page open or with another page in its place. */
  const draw = async (open: boolean) => {
    await act(async () => root.render(createElement(MemoryRouter, null,
      createElement(ToastHost),
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: open ? createElement(QaPage) : null }))))));
    await settle();
  };
  await draw(true);
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const labelled = (label: string) => all().filter((n) => n.attributes['aria-label'] === label);
  const buttons = (name: string) => all().filter((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const call = async (n: any, handler: string, event: unknown = {}) => { assert.ok(n, 'nothing to act on'); await act(async () => { props(n)[handler](event); }); };
  return {
    net, store, qa, settle, draw,
    checks: () => JSON.parse(store.get(qa.id).data.items) as Check[],
    text: () => box.textContent as string,
    values: (label: string) => labelled(label).map((n) => props(n).value as string),
    ticked: () => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-checked'] === 'true').map((n) => n.attributes['aria-label']),
    /** Whether each button with this text can be pressed. */
    usable: (name: string) => buttons(name).map((n) => !props(n).disabled),
    /** Presses the first report button. The issue stays unanswered. */
    report: () => call(buttons('Report issue')[0], 'onClick'),
    /** Presses it twice before the screen is drawn again. */
    async pressTwice() { const b = buttons('Report issue')[0]; await act(async () => { props(b).onClick({}); props(b).onClick({}); }); },
    /** Answers every held report. */
    async answer() { const now = held; held = []; await act(async () => now.forEach((f) => f())); await settle(); },
    tick: (check: number, result: string) => call(labelled(result).filter((n) => n.attributes.role === 'radio')[check], 'onClick'),
    type: (label: string, value: string, nth = 0) => call(labelled(label)[nth], 'onChange', { target: { value } }),
    remove: (check: number) => call(labelled('Remove check')[check], 'onClick'),
    async add(text: string) {
      await call(labelled('Add a check')[0], 'onChange', { target: { value: text } });
      await call(labelled('Add a check')[0], 'onKeyDown', { key: 'Enter', shiftKey: false, preventDefault() {} });
    },
    async open(name: string) {
      await call(all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name)), 'onClick');
      await settle();
    },
  };
}
type View = Awaited<ReturnType<typeof show>>;

/** Ticks a check, types a note and adds a check. */
async function keepTesting(view: View) {
  await view.tick(0, 'Pass');
  await view.type('Note for this check', 'Only after a restart');
  await view.add('Locks');
}
const KEPT = [
  { id: 'a', text: 'Opens', state: 'pass', note: '' },
  { id: 'b', text: 'Saves', state: 'fail', note: 'Only after a restart · Issue created' },
  { id: 'c', text: 'Closes', state: 'fail', note: '' },
];
function assertKept(view: View) {
  const stored = view.checks();
  assert.deepEqual(stored.slice(0, 3), KEPT);
  assert.deepEqual(stored.slice(3).map((i) => i.text), ['Locks']);
}
function assertShown(view: View) {
  assert.deepEqual(view.values('Check'), ['Opens', 'Saves', 'Closes', 'Locks']);
  assert.deepEqual(view.values('Note for this check'), ['Only after a restart · Issue created']);
  assert.deepEqual(view.ticked(), ['Pass', 'Fail', 'Fail', 'Not tested']);
}

test('QA report: ticks, notes and checks added while the issue is being created stay', async (t) => {
  const view = await show(t);
  await view.report();
  await keepTesting(view);
  await view.answer();
  assertShown(view);
  assertKept(view);
  assert.match(view.text(), /Created issue "Saves"/);
});

test('QA report: changes still waiting to be saved when the issue is answered stay', async (t) => {
  const view = await show(t);
  await view.report();
  await view.settle();
  await keepTesting(view);
  await view.answer();
  assertShown(view);
  assertKept(view);
});

test('QA report: a check removed meanwhile stays removed', async (t) => {
  const view = await show(t);
  await view.report();
  await view.remove(1);
  await view.settle();
  await view.answer();
  assert.deepEqual(view.values('Check'), ['Opens', 'Closes']);
  assert.deepEqual(view.checks().map((i) => i.id), ['a', 'c']);
  assert.doesNotMatch(JSON.stringify(view.checks()), /Issue created/);
});

for (const back of [true, false]) {
  test(`QA report: nothing is reverted after switching to another checklist${back ? ' and back' : ''}`, async (t) => {
    const view = await show(t);
    await view.report();
    await keepTesting(view);
    await view.open('Second check');
    if (back) {
      await view.open('Release check');
      assert.deepEqual(view.usable('Creating issue…'), [false], 'still being reported');
    }
    await view.answer();
    if (!back) {
      assert.deepEqual(view.values('Check'), ['Rings']);
      assertKept(view);
      await view.open('Release check');
    }
    assertShown(view);
    assertKept(view);
  });
}

for (const back of [true, false]) {
  test(`QA report: nothing is reverted after leaving the page${back ? ' and coming back' : ''}`, async (t) => {
    const view = await show(t);
    await view.report();
    await keepTesting(view);
    await view.draw(false);
    if (back) await view.draw(true);
    await view.answer();
    assertKept(view);
    if (!back) await view.draw(true);
    assertShown(view);
  });
}

test('QA report: after leaving the page, a change made somewhere else is not written over', async (t) => {
  const view = await show(t);
  await view.report();
  await view.draw(false);
  view.store.update(view.qa.id, { data: { items: JSON.stringify(CHECKS.map((i) => ({ ...i, state: 'skip' }))) } });
  await view.answer();
  assert.deepEqual(view.checks().map((i) => [i.state, i.note]), [['skip', ''], ['skip', 'Nothing happened · Issue created'], ['skip', '']]);
});

test('QA report: a checklist that cannot be read again is left alone, and the message says what to do', async (t) => {
  const view = await show(t);
  await view.report();
  await view.draw(false);
  view.net.noReading = true;
  await view.answer();
  assert.deepEqual(view.checks(), CHECKS);
  assert.match(view.text(), /could not be marked “Issue created”\. Do not report it again/);
});

test('QA report: two presses make one issue, and other checks stay usable', async (t) => {
  const view = await show(t);
  // Both presses arrive before the button is drawn as disabled.
  await view.report();
  assert.deepEqual(view.usable('Creating issue…'), [false]);
  assert.deepEqual(view.usable('Report issue'), [true], 'the other failed check can still be reported');
  assert.equal(view.net.posts, 1);
  await view.report(); // the other check
  assert.equal(view.net.posts, 2);
  await view.answer();
  assert.deepEqual(view.usable('Report issue'), [true, true]);
  assert.deepEqual(view.checks().map((i) => i.note), ['', 'Nothing happened · Issue created', 'Issue created']);
});

test('QA report: pressing the same button twice at once sends one request', async (t) => {
  const view = await show(t);
  await view.pressTwice();
  assert.equal(view.net.posts, 1);
});

test('QA report: a failed report changes nothing and can be tried again', async (t) => {
  const view = await show(t);
  view.net.offline = true;
  await view.report();
  await view.answer();
  assert.deepEqual(view.values('Note for this check'), ['Nothing happened']);
  assert.deepEqual(view.checks(), CHECKS);
  assert.deepEqual(view.usable('Report issue'), [true, true]);
  assert.match(view.text(), /Check your connection/);
  view.net.offline = false;
  await view.report();
  await view.answer();
  assert.equal(view.net.posts, 2);
  assert.equal(view.checks()[1].note, 'Nothing happened · Issue created');
});

// Checks written through the API may have no id. They must still be found when the issue is answered.
const NO_IDS = CHECKS.map(({ id: _, ...check }) => check);

for (const { how, leave, back } of [
  { how: 'staying on it', leave: null, back: null },
  { how: 'switching to another checklist', leave: (v: View) => v.open('Second check'), back: null },
  { how: 'switching to another checklist and back', leave: (v: View) => v.open('Second check'), back: (v: View) => v.open('Release check') },
  { how: 'leaving the page', leave: (v: View) => v.draw(false), back: null },
  { how: 'leaving the page and coming back', leave: (v: View) => v.draw(false), back: (v: View) => v.draw(true) },
]) {
  test(`QA report: checks stored without ids are marked after ${how}`, async (t) => {
    const view = await show(t, NO_IDS);
    await view.report();
    await leave?.(view);
    if (back) await back(view);
    if (!leave || back) {
      assert.deepEqual(view.usable('Creating issue…'), [false], 'still being reported');
      assert.deepEqual(view.usable('Report issue'), [true]);
    }
    await view.answer();
    assert.deepEqual(view.checks().map((i) => i.note), ['', 'Nothing happened · Issue created', '']);
    assert.doesNotMatch(view.text(), /could not be marked/);
  });
}

test('QA checks without an id get the same one on every read, and no two share one', () => {
  const stored = JSON.stringify([{ text: 'Opens' }, { text: 'Opens' }, { text: ' Saves ' }]);
  const ids = parseItems(stored).map((i) => i.id);
  assert.deepEqual(parseItems(stored).map((i) => i.id), ids);
  assert.equal(new Set(ids).size, 3);
  // An id already in use, saved earlier for the same text, is not given out again.
  const mixed = parseItems(JSON.stringify([{ text: 'Opens' }, { id: ids[0], text: 'Opens' }])).map((i) => i.id);
  assert.equal(new Set(mixed).size, 2);
  assert.ok([...ids, ...mixed].every((id) => id.length <= 20));
});
