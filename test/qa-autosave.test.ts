// A QA checklist saves by itself after a short delay. No edit may be lost to that delay: not by a second edit,
// not by leaving, and a save still on its way must never undo the reset of a new run.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { HttpError, Store } from '../server/store.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into and for its buttons to be pressed.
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
  addEventListener() {} removeEventListener() {} focus() {} scrollIntoView() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);
const savesFile: string = '../web/src/page-saves.ts';
const { QA_UNSEEN } = await import(savesFile);

const CHECKS = [{ id: 'a', text: 'Opens', state: 'todo', note: '' }, { id: 'b', text: 'Saves', state: 'fail', note: '' }];

/** Draws the QA page with two checklists, "First" on screen. Time only passes when a test says so. */
async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (name: string) => store.create({ kind: 'qa', project_id: project.id, data: { name, notes: '', items: JSON.stringify(CHECKS) } });
  const first = make('First'); make('Second');

  // `sent` is what each change carried, in the order it reached the planner.
  const net = { offline: false, hold: null as null | Promise<void>, sent: [] as Record<string, string>[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method && init.method !== 'GET') {
      assert.equal(`${init.method} ${path}`, `PATCH /api/entities/${first.id}`);
      const body = JSON.parse(String(init.body)) as { data: Record<string, string> };
      net.sent.push(body.data);
      await net.hold;
      if (net.offline) throw new TypeError('fetch failed');
      try { return reply(store.update(first.id, body)); }
      catch (e) { assert.ok(e instanceof HttpError, String(e)); return reply({ error: e.message }, e.status); }
    }
    return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
  }) as typeof fetch;

  const box = page.createElement('div');
  const root = createRoot(box);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // toasts, reloads and the autosave wait on timers
  /** Lets answers arrive and the screen redraw, without any time passing. */
  const answers = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((done) => setImmediate(done)); });
  const wait = async (ms: number) => { await act(async () => { t.mock.timers.tick(ms); }); await answers(); };
  t.after(async () => {
    net.offline = false; net.hold = null;
    await wait(1000);
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
    for (let i = 1; i < 50; i++) dismiss(i);
  });
  let navigate!: (to: string) => void;
  function Nav() { navigate = useNavigate(); return null; }
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/qa'] },
    createElement(ToastHost), createElement(Nav),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
      createElement(Route, { path: 'qa', element: createElement(QaPage) }),
      createElement(Route, { path: '*', element: createElement('p', null, 'Another page') }))))));
  await answers();

  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const labelled = (label: string, nth = 0) => { const n = all().filter((x) => x.attributes['aria-label'] === label)[nth]; assert.ok(n, `nothing labelled "${label}"`); return n; };
  const button = (starts: string) => { const b = all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(starts)); assert.ok(b, `no button "${starts}"`); return b; };
  const press = async (starts: string) => { const b = button(starts); await act(async () => { props(b).onClick({}); }); await answers(); };
  return {
    net, press, wait, answers,
    saved: () => store.get(first.id).data,
    states: () => (JSON.parse(store.get(first.id).data.items) as { state: string }[]).map((i) => i.state),
    runs: () => JSON.parse(store.get(first.id).data.runs || '[]') as { pass: number; fail: number; todo?: number }[],
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    shown: (label: string) => props(labelled(label)).value as string,
    ticked: () => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-checked'] === 'true').map((n) => n.attributes['aria-label']),
    async type(label: string, value: string) { const n = labelled(label); await act(async () => { props(n).onChange({ target: { value } }); }); },
    async tick(check: number, result: string) { const n = labelled(result, check); await act(async () => { props(n).onClick({}); }); },
    async go(to: string) { await act(async () => navigate(to)); await answers(); },
  };
}

test('QA autosave: two quick edits to different fields are both saved', async (t) => {
  const view = await show(t);
  await view.type('Checklist name', 'Release');
  await view.wait(400);
  await view.type('Notes', 'Use the spare key');
  await view.wait(400);
  await view.tick(0, 'Pass');
  await view.wait(499);
  assert.equal(view.net.sent.length, 0, 'still inside the delay after the last edit');
  await view.wait(1);
  assert.equal(view.net.sent.length, 1, 'one save carries all three edits');
  assert.equal(view.saved().name, 'Release');
  assert.equal(view.saved().notes, 'Use the spare key');
  assert.deepEqual(view.states(), ['pass', 'fail']);
});

for (const { how, leave } of [
  { how: 'opening another page', leave: (view: Awaited<ReturnType<typeof show>>) => view.go('/elsewhere') },
  { how: 'switching checklists', leave: (view: Awaited<ReturnType<typeof show>>) => view.press('Second') },
]) {
  test(`QA autosave: ${how} before the delay ends saves at once`, async (t) => {
    const view = await show(t);
    await view.type('Checklist name', 'Release');
    await view.type('Notes', 'Use the spare key');
    assert.equal(view.net.sent.length, 0);
    await leave(view);
    assert.equal(view.saved().name, 'Release');
    assert.equal(view.saved().notes, 'Use the spare key');
    await view.wait(1000);
    assert.equal(view.net.sent.length, 1, 'the cancelled delay sends nothing more');
  });

  test(`QA autosave: a save that fails after ${how} says so in plain words and is kept`, async (t) => {
    const view = await show(t);
    view.net.offline = true;
    await view.type('Notes', 'Use the spare key');
    await leave(view);
    assert.equal(view.net.sent.length, 1);
    assert.ok(view.text().includes(QA_UNSEEN), view.text());
    assert.doesNotMatch(view.text(), /fetch failed/);
    // Coming back shows the typed text, why it is not saved, and a way to send it.
    await view.go('/elsewhere');
    await view.go('/qa');
    await view.press('First');
    assert.equal(view.shown('Notes'), 'Use the spare key');
    assert.ok(view.alerts().some((a) => /“First” is not saved yet.*Try again.*Can't reach your planner/.test(a)), view.alerts().join('\n'));
    view.net.offline = false;
    await view.press('Try again');
    assert.equal(view.saved().notes, 'Use the spare key');
  });
}

/** Presses the button and confirms the question, without any time passing. */
async function newRun(view: Awaited<ReturnType<typeof show>>) {
  await view.press('Save and start a new run');
  await view.press('Save and reset');
}

/** The checklist is reset and stays reset, on screen and on the planner, with one run holding the old results. */
async function staysReset(view: Awaited<ReturnType<typeof show>>) {
  await view.wait(1000);
  await view.wait(1000);
  assert.deepEqual(view.states(), ['todo', 'todo']);
  assert.deepEqual(view.ticked(), ['Not tested', 'Not tested']);
  assert.deepEqual(view.runs().map((r) => [r.pass, r.fail]), [[1, 1]]);
}

test('QA autosave: a save still waiting when a new run is confirmed cannot write the old results back', async (t) => {
  const view = await show(t);
  await view.tick(0, 'Pass');
  await view.type('Notes', 'Use the spare key');
  assert.equal(view.net.sent.length, 0);
  await newRun(view);
  await staysReset(view);
  assert.equal(view.saved().notes, 'Use the spare key');
  // The waiting edit goes first, and nothing sends the old results after the reset.
  assert.deepEqual(view.net.sent.map((d) => !!d.runs), [false, true]);
});

test('QA autosave: a new run waits for a save that is on its way', async (t) => {
  const view = await show(t);
  let answer!: () => void;
  view.net.hold = new Promise<void>((done) => { answer = done; });
  await view.tick(0, 'Pass');
  await view.wait(500);
  assert.equal(view.net.sent.length, 1);
  await newRun(view);
  await view.wait(1000);
  assert.equal(view.net.sent.length, 1, 'the run is not sent while the older save has no answer');
  view.net.hold = null;
  await act(async () => answer());
  await view.answers();
  await staysReset(view);
  assert.deepEqual(view.net.sent.map((d) => !!d.runs), [false, true]);
});

test('QA autosave: a save that failed before a new run is not sent over the reset later', async (t) => {
  const view = await show(t);
  view.net.offline = true;
  await view.tick(0, 'Pass');
  await view.wait(500);
  assert.equal(view.alerts().length, 1);
  view.net.offline = false;
  await newRun(view);
  await staysReset(view);
  assert.deepEqual(view.alerts(), []);
});
