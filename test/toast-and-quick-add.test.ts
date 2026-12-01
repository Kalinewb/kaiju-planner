// Error messages stay until they are closed, and Quick add and Clear conversation say when they fail.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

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
  addEventListener() {} removeEventListener() {} focus() {}
  scrollIntoView() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`);
const { ToastHost, toast, dismiss } = await load('toast.tsx');
const { QuickAddDialog } = await load('quickadd.tsx');
const { Assistant } = await load('assistant.tsx');

const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws a screen beside the messages, in a project. `planner` answers what the screen asks for. */
async function draw(t: TestContext, screen: ReactElement | null, project: unknown = {}, planner?: (url: string, init: RequestInit) => unknown) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  if (planner) globalThis.fetch = (async (url: string, init: RequestInit = {}) => new Response(JSON.stringify(await planner(url, init)))) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }); // messages and reloads wait on timers
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 100; i++) dismiss(i); });
  /** Lets requests finish and the reload that follows a change (60 ms after it) happen. */
  const settle = () => act(async () => { for (let i = 0; i < 10; i++) { t.mock.timers.tick(10); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    screen && createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: screen }))))));
  await settle();
  const all = (): any[] => box.all();
  const buttons = (name: string) => all().filter((n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
  const one = (nodeName: string) => all().find((n) => n.nodeName === nodeName);
  return {
    settle, all, buttons, one,
    text: () => box.textContent as string,
    /** The messages in the corner and on the screen that are announced as errors. */
    alerts: (): string[] => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
    async press(name: string) {
      const [button] = buttons(name);
      assert.ok(button, `no button "${name}"`);
      await act(async () => { await props(button).onClick?.({}); });
      await settle();
    },
  };
}
type View = Awaited<ReturnType<typeof draw>>;

const wait = (t: TestContext, ms: number) => act(async () => { t.mock.timers.tick(ms); });
const say = (text: string, opts?: Record<string, unknown>) => act(async () => { toast(text, opts); });

test('messages: an error is still shown after 30 seconds and goes when it is closed', async (t) => {
  const view = await draw(t, null);
  await say('It did not save.', { tone: 'bad' });
  await wait(t, 30_000);
  assert.deepEqual(view.alerts(), ['It did not save.×']);
  await view.press('Dismiss');
  assert.deepEqual(view.alerts(), []);
});

test('messages: an error with a button stays too', async (t) => {
  const view = await draw(t, null);
  await say('It did not save.', { tone: 'bad', action: { label: 'Open', run: () => {} } });
  await wait(t, 600_000);
  assert.match(view.text(), /It did not save\./);
});

test('messages: a confirmation goes after 4 seconds, one with a button after 10, and a given time is kept', async (t) => {
  const view = await draw(t, null);
  await say('Saved.');
  await say('Deleted.', { action: { label: 'Undo', run: () => {} } });
  await say('Could not log out.', { tone: 'bad', ms: 8000 });
  await wait(t, 3999);
  assert.match(view.text(), /Saved\./);
  await wait(t, 1);
  assert.doesNotMatch(view.text(), /Saved\./);
  await wait(t, 3999);
  assert.match(view.text(), /Could not log out\./);
  await wait(t, 1);
  assert.doesNotMatch(view.text(), /Could not log out\./);
  await wait(t, 1999);
  assert.match(view.text(), /Deleted\./);
  await wait(t, 1);
  assert.equal(view.text(), '');
});

/** What the browser tells a message when the pointer or the keyboard arrives and leaves. */
const holds = {
  pointer: { arrive: (m: any) => props(m).onPointerEnter(), leave: (m: any) => props(m).onPointerLeave() },
  keyboard: { arrive: (m: any) => props(m).onFocus(), leave: (m: any) => props(m).onBlur({ relatedTarget: null, currentTarget: { contains: () => false } }) },
};

for (const [what, { arrive, leave }] of Object.entries(holds)) {
  for (const opts of [{}, { tone: 'bad', ms: 8000 }]) {
    test(`messages: ${opts.tone === 'bad' ? 'a timed error' : 'a confirmation'} does not close while the ${what} is on it`, async (t) => {
      const view = await draw(t, null);
      await say('Look at this.', opts);
      const message = view.all().find((n) => n.attributes.role === (opts.tone === 'bad' ? 'alert' : 'status'));
      const ms = opts.ms ?? 4000;
      await wait(t, ms - 1);
      await act(async () => { arrive(message); });
      await wait(t, 60_000);
      assert.match(view.text(), /Look at this\./);
      await act(async () => { leave(message); });
      await wait(t, 2999); // the time that was left, at least 3 s: not before
      assert.match(view.text(), /Look at this\./);
      await wait(t, 1);
      assert.equal(view.text(), '');
    });
  }
}

test('messages: the clock waits for both the pointer and the keyboard, and moving between its buttons is not leaving', async (t) => {
  const view = await draw(t, null);
  await say('Deleted.', { action: { label: 'Undo', run: () => {} } });
  const message = view.all().find((n) => n.attributes.role === 'status');
  await act(async () => { holds.pointer.arrive(message); holds.keyboard.arrive(message); });
  await act(async () => { holds.pointer.leave(message); props(message).onBlur({ relatedTarget: {}, currentTarget: { contains: () => true } }); });
  await wait(t, 60_000);
  assert.match(view.text(), /Deleted\./);
  await act(async () => { holds.keyboard.leave(message); });
  await wait(t, 10_000);
  assert.equal(view.text(), '');
});

test('messages: pointing at an error does not start a clock', async (t) => {
  const view = await draw(t, null);
  await say('It did not save.', { tone: 'bad' });
  const message = view.all().find((n) => n.attributes.role === 'alert');
  await act(async () => { holds.pointer.arrive(message); holds.pointer.leave(message); });
  await wait(t, 600_000);
  assert.match(view.text(), /It did not save\./);
});

test('messages: the close button is 44 pixels square', async (t) => {
  const view = await draw(t, null);
  await say('Saved.');
  assert.match(view.buttons('Dismiss')[0].attributes.class, /(?=.*\bh-11\b)(?=.*\bw-11\b)/);
});

/** Quick add over a project with one component. */
async function quickAdd(t: TestContext, { scope = false, listFails = false } = {}) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const pond = store.create({ kind: 'part', project_id: project.id, data: { name: 'Pond' } });
  const net = { listFails, saveFails: false, closed: 0, sent: [] as any[], wait: null as Promise<void> | null };
  let shown: ReactElement = createElement(QuickAddDialog, { open: true, onClose: () => { net.closed++; } });
  if (scope) {
    const { ScopeContext } = await load('scope.tsx');
    shown = createElement(ScopeContext.Provider, { value: { nodeId: pond.id, base: '' } }, shown);
  }
  const view = await draw(t, shown, project, async (url, init) => {
    const [, query] = url.split('?');
    if (init.method === 'POST') {
      net.sent.push(JSON.parse(String(init.body)));
      await net.wait;
      if (net.saveFails) throw new TypeError('fetch failed');
      return store.create(net.sent.at(-1));
    }
    if (net.listFails) throw new TypeError('fetch failed');
    return store.list(Object.fromEntries(new URLSearchParams(query)));
  });
  const input = () => view.one('INPUT');
  return {
    ...view, net, store, project, pond, input,
    type: (title: string) => act(async () => { props(input()).onChange({ target: { value: title } }); }),
    submit: () => props(view.one('FORM')).onSubmit({ preventDefault() {} }),
    addButton: () => props(view.buttons('Add idea')[0]),
    features: () => store.list({ project_id: project.id, kind: 'feature' }),
  };
}

for (const when of ['before the screen is drawn again', 'after the screen is drawn again']) {
  test(`quick add: a second submit ${when} creates nothing more, and Add waits`, async (t) => {
    const view = await quickAdd(t);
    let saved!: () => void;
    view.net.wait = new Promise<void>((done) => { saved = done; });
    await view.type('Bench');
    if (when.startsWith('before')) await act(async () => { view.submit(); view.submit(); });
    else { await act(async () => { view.submit(); }); await act(async () => { view.submit(); }); }
    assert.equal(view.net.sent.length, 1);
    assert.equal(view.addButton().disabled, true);
    assert.equal(props(view.input()).readOnly, true);
    saved();
    await view.settle();
    assert.equal(view.net.sent.length, 1);
    assert.deepEqual(view.features().map((f) => f.title), ['Bench']);
    assert.equal(view.net.closed, 1);
  });
}

test('quick add: a failed save keeps the title, the message stays, and trying again takes it away', async (t) => {
  const view = await quickAdd(t);
  view.net.saveFails = true;
  await view.type('Bench');
  await act(async () => { view.submit(); });
  await view.settle();
  await wait(t, 30_000);
  assert.deepEqual(view.alerts(), [`${OFFLINE}×`]);
  assert.equal(props(view.input()).value, 'Bench');
  assert.equal(view.addButton().disabled, false);
  view.net.saveFails = false;
  await act(async () => { view.submit(); });
  await view.settle();
  assert.deepEqual(view.alerts(), []);
  assert.deepEqual(view.features().map((f) => f.title), ['Bench']);
});

test('quick add: a list of components that cannot be loaded is explained, offers Try again, and the whole project still works', async (t) => {
  const view = await quickAdd(t, { listFails: true });
  assert.deepEqual(view.alerts(), [`Could not load the list of components. ${OFFLINE}Try againYou can still add this to the whole project.`]);
  assert.equal(view.one('SELECT'), undefined);
  // The button is inside the form, so it must not also submit it.
  assert.equal(props(view.buttons('Try again')[0]).type, 'button');
  await view.type('Bench');
  await act(async () => { view.submit(); });
  await view.settle();
  assert.deepEqual(view.net.sent.map((b) => [b.data.name, b.data.part_id]), [['Bench', '']]);
  view.net.listFails = false;
  await view.press('Try again');
  assert.deepEqual(view.alerts(), []);
  assert.deepEqual(view.one('SELECT').options.map((o: any) => o.textContent), ['The whole project', 'Pond']);
});

test('quick add: on a component, a failed list still shows where it will go and lets you choose the whole project', async (t) => {
  const view = await quickAdd(t, { scope: true, listFails: true });
  assert.equal(view.buttons('Try again').length, 1);
  assert.doesNotMatch(view.text(), /You can still add this to the whole project/);
  const select = view.one('SELECT');
  assert.deepEqual(select.options.map((o: any) => o.textContent), ['The whole project', 'The component you chose']);
  assert.equal(props(select).value, view.pond.id);
  await act(async () => { props(select).onChange({ target: { value: '' } }); });
  await view.type('Bench');
  await act(async () => { view.submit(); });
  await view.settle();
  assert.equal(view.net.sent[0].data.part_id, '');
});

/** The Planning Assistant with one saved exchange, over a planner whose Clear can be made to fail. */
async function assistant(t: TestContext) {
  const net = { clearFails: true, clears: 0 };
  let history = [{ id: 'm1', role: 'user', content: 'Add a pond' }, { id: 'm2', role: 'assistant', content: 'How big?' }];
  const view = await draw(t, createElement(Assistant), { id: 'p1' }, (url, init) => {
    if (url === '/api/ai/status') return { enabled: true, hasKey: true };
    if (init.method === 'DELETE') {
      net.clears++;
      if (net.clearFails) throw new TypeError('fetch failed');
      history = [];
      return { ok: true };
    }
    return history;
  });
  await view.press('Clear conversation');
  return { ...view, net };
}
const asking = (view: View) => /Clear this conversation\?/.test(view.text());

test('assistant: a failed clear says so, keeps the messages and the question, and can be tried again', async (t) => {
  const view = await assistant(t);
  await view.press('Clear');
  await wait(t, 30_000);
  assert.deepEqual(view.alerts(), [`The conversation was not cleared. ${OFFLINE} If it keeps happening, reload the page and try again.×`]);
  assert.match(view.text(), /Add a pond.*How big\?/);
  assert.ok(asking(view));
  await view.press('Clear');
  assert.equal(view.alerts().length, 1, 'one message, not one for every try');
  view.net.clearFails = false;
  await view.press('Clear');
  assert.equal(view.net.clears, 3);
  assert.deepEqual(view.alerts(), []);
  assert.doesNotMatch(view.text(), /Add a pond|How big\?/);
  assert.ok(!asking(view));
});

test('assistant: after a failed clear, Cancel leaves the conversation and the message', async (t) => {
  const view = await assistant(t);
  await view.press('Clear');
  await view.press('Cancel');
  assert.ok(!asking(view));
  assert.match(view.text(), /Add a pond/);
  assert.equal(view.alerts().length, 1);
});
