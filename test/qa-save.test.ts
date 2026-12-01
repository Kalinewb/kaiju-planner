// A QA checklist save that fails says so, keeps what is on screen, and never claims the run was saved.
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

const CHECKS = [{ id: 'a', text: 'Opens', state: 'pass', note: '' }, { id: 'b', text: 'Saves', state: 'fail', note: 'Nothing happened' }];

/** Draws the QA page with one tested checklist. While `broken` is set, every change fails in that way. */
async function show(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const shed = make('part', { name: 'Shed' }), gate = make('part', { name: 'Gate' });
  const lock = make('feature', { name: 'Lock' }), bell = make('feature', { name: 'Bell' });
  const qa = make('qa', { name: 'Release check', part_id: shed.id, feature_id: lock.id, items: JSON.stringify(CHECKS) });

  const net = { broken: null as null | 'offline' | 'error', sent: 0, hold: null as null | Promise<void> };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method && init.method !== 'GET') {
      assert.equal(`${init.method} ${path}`, `PATCH /api/entities/${qa.id}`);
      net.sent++;
      await net.hold;
      if (net.broken === 'offline') throw new TypeError('fetch failed');
      if (net.broken === 'error') return reply({ error: 'SQLITE_BUSY: database is locked' }, 500);
      try { return reply(store.update(qa.id, JSON.parse(String(init.body)))); }
      catch (e) { assert.ok(e instanceof HttpError, String(e)); return reply({ error: e.message }, e.status); }
    }
    return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout'] }); // toasts, reloads and the autosave wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const select = (id: string) => { const s = all().find((n) => n.attributes.id === id); assert.ok(s, `no list "${id}"`); return s; };
  return {
    net, store, qa, shed, gate, lock, bell, settle,
    saved: () => store.get(qa.id).data,
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert'),
    /** The result ticked for each check on screen. */
    ticked: () => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-checked'] === 'true').map((n) => n.attributes['aria-label']),
    shown: (id: string) => props(select(id)).value as string,
    button,
    /** Presses a button. A handler that rejects is what a browser would report as an unhandled rejection. */
    async press(name: string) {
      const b = button(name);
      assert.ok(b, `no button "${name}"`);
      await act(async () => { await assert.doesNotReject(async () => { await props(b).onClick({}); }); });
      await settle();
    },
    /** Presses a button without waiting for what it started, for a save that is still unanswered. */
    async start(name: string) { const b = button(name); await act(async () => { props(b).onClick({}); }); },
    async tick(check: number, result: string) {
      const b = all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-label'] === result)[check];
      await act(async () => { props(b).onClick({}); });
    },
    /** Types into the box with this label, without letting any time pass. */
    async type(label: string, value: string, nth = 0) {
      const box = all().filter((n) => n.attributes['aria-label'] === label)[nth];
      assert.ok(box, `no box "${label}"`);
      await act(async () => { props(box).onChange({ target: { value } }); });
    },
    async choose(id: string, value: string) {
      const s = select(id);
      await act(async () => { await assert.doesNotReject(async () => { await props(s).onChange({ target: { value } }); }); });
      await settle();
    },
  };
}
type View = Awaited<ReturnType<typeof show>>;

const NOT_SAYS_SAVED = /Run saved|checklist is reset|SQLITE|fetch failed/;
const runs = (view: View) => JSON.parse(view.saved().runs || '[]') as { pass: number; fail: number }[];
const states = (view: View) => (JSON.parse(view.saved().items) as { state: string }[]).map((i) => i.state);

for (const how of ['offline', 'error'] as const) {
  const failsAndRecovers = async (view: View, act: () => Promise<void>, says: string) => {
    view.net.broken = how;
    await act();
    assert.equal(view.net.sent, 1);
    assert.deepEqual(view.alerts().map((n) => n.textContent), [says]);
    assert.ok(scrolled.includes(view.alerts()[0]), 'the message is scrolled into sight');
    assert.doesNotMatch(view.text(), NOT_SAYS_SAVED);
    // Trying again once the connection is back works and takes the message away.
    view.net.broken = null;
    await act();
    assert.deepEqual(view.alerts(), []);
  };

  test(`QA: a failed “Save this run” keeps the checks and says so (${how})`, async (t) => {
    const view = await show(t);
    await failsAndRecovers(view, async () => {
      await view.press('Save this run');
      assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
      if (view.net.broken) { assert.equal(runs(view).length, 0); assert.doesNotMatch(view.text(), /Past runs/); }
    }, 'Could not save this run. Your checks are still here. Check your connection and try again.');
    assert.equal(runs(view).length, 1);
    assert.match(view.text(), /Run saved\./);
    assert.match(view.text(), /Past runs/);
  });

  test(`QA: a failed “Save and start a new run” does not reset the checks (${how})`, async (t) => {
    const view = await show(t);
    await failsAndRecovers(view, async () => {
      await view.press('Save and start a new run');
      await view.press('Save and reset');
      assert.equal(view.button('Save and reset'), undefined, 'the question is closed');
      if (!view.net.broken) return;
      assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
      assert.deepEqual(states(view), ['pass', 'fail']);
      assert.equal(runs(view).length, 0);
    }, 'Could not save this run, so the checklist was not reset. Check your connection and try again.');
    assert.deepEqual(view.ticked(), ['Not tested', 'Not tested']);
    assert.deepEqual(states(view), ['todo', 'todo']);
    assert.deepEqual(runs(view).map((r) => [r.pass, r.fail]), [[1, 1]]);
    assert.match(view.text(), /Run saved\. The checklist is reset for the next run\./);
  });

  for (const { list, field, what, from, to } of [
    { list: 'qa-comp', field: 'part_id', what: 'component', from: 'shed', to: 'gate' },
    { list: 'qa-feat', field: 'feature_id', what: 'feature', from: 'lock', to: 'bell' },
  ] as const) {
    test(`QA: a failed ${what} choice goes back to the saved one and says so (${how})`, async (t) => {
      const view = await show(t);
      await failsAndRecovers(view, async () => {
        await view.choose(list, view[to].id);
        const now = view.net.broken ? view[from].id : view[to].id;
        assert.equal(view.shown(list), now);
        assert.equal(view.saved()[field], now);
        assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
      }, `Could not change the ${what}. Check your connection and choose it again.`);
    });
  }
}

test('QA: a new run resets the screen only once saved, and keeps a result ticked while saving', async (t) => {
  const view = await show(t);
  let answer!: () => void;
  view.net.hold = new Promise<void>((done) => { answer = done; });
  await view.press('Save and start a new run');
  await view.start('Save and reset');
  await view.settle();
  assert.deepEqual(view.ticked(), ['Pass', 'Fail'], 'nothing is reset while the save has no answer');
  assert.doesNotMatch(view.text(), NOT_SAYS_SAVED);
  await view.tick(0, 'Skip');
  view.net.hold = null;
  await act(async () => answer());
  await view.settle();
  assert.deepEqual(view.ticked(), ['Skip', 'Not tested']);
  assert.deepEqual(states(view), ['skip', 'todo']);
  assert.equal(runs(view).length, 1);
});

// The planner turns these down itself, so “check your connection” would send people the wrong way.
for (const { name, text, why } of [
  { name: 'an empty check', text: '', why: 'Check 1 needs some text.' },
  { name: 'a check that is too long', text: 'x'.repeat(501), why: 'Check 1 is longer than 500 characters.' },
]) {
  for (const { reset, what } of [
    { reset: false, what: 'Could not save this run. Your checks are still here.' },
    { reset: true, what: 'Could not save this run, so the checklist was not reset.' },
  ]) {
    test(`QA: a run refused for ${name} says why (${reset ? 'new run' : 'this run'})`, async (t) => {
      const view = await show(t);
      await view.type('Check', text);
      if (reset) { await view.press('Save and start a new run'); await view.press('Save and reset'); } else await view.press('Save this run');
      // The autosave of the same text shows its own message in the corner; this is the one under the buttons.
      assert.ok(view.alerts().some((n) => n.textContent === `${what} ${why} Fix that, then try again.`), view.text());
      assert.doesNotMatch(view.text(), /Check your connection|Run saved/);
      assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
      assert.equal(runs(view).length, 0);
    });
  }
}

for (const { list, what, choice } of [{ list: 'qa-comp', what: 'component', choice: 'gate' }, { list: 'qa-feat', what: 'feature', choice: 'bell' }] as const) {
  test(`QA: choosing a ${what} that was deleted meanwhile says why`, async (t) => {
    const view = await show(t);
    const before = view.shown(list);
    view.store.remove(view[choice].id, false);
    await view.choose(list, view[choice].id);
    const [alert, ...more] = view.alerts().map((n) => n.textContent);
    assert.deepEqual(more, []);
    assert.match(alert, new RegExp(`^Could not change the ${what}\\. .*does not exist in this project\\. Reload this page, then choose it again\\.$`));
    assert.equal(view.shown(list), before);
  });
}

test('QA: a checklist that was deleted meanwhile stays on screen and says where it went', async (t) => {
  const view = await show(t);
  view.store.remove(view.qa.id, false);
  await view.press('Save this run');
  assert.deepEqual(view.alerts().map((n) => n.textContent), ['Could not save this run. Your checks are still here. This checklist is no longer there. If it was deleted, restore it from the Trash, then reload this page.']);
  assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
});

for (const { label, field, typed } of [{ label: 'Notes', field: 'notes', typed: 'Use the spare key' }, { label: 'Checklist name', field: 'name', typed: 'Second release' }]) {
  test(`QA: ${field} typed while a new run is saving: saved too`, async (t) => {
    const view = await show(t);
    let answer!: () => void;
    view.net.hold = new Promise<void>((done) => { answer = done; });
    await view.press('Save and start a new run');
    await view.start('Save and reset');
    await view.tick(0, 'Skip');
    await view.type(label, typed);
    view.net.hold = null;
    // The answer arrives before the typed text has waited long enough to be sent.
    await act(async () => { answer(); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
    assert.match(view.text(), /Run saved\./);
    await view.settle();
    assert.equal(view.saved()[field], typed);
    assert.deepEqual(states(view), ['skip', 'todo']);
    assert.match(view.text(), /Saved ✓/);
  });
}
