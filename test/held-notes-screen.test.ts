// Keeping an idea on this device (Settings → Experimental → "Write ideas without a connection"), on screen:
// the Offline screen's box, Quick add's "Keep on this device", the Login screen's Remove with Undo, and the one
// shared "What to add" choice. Device storage is a Map-backed fake, so nothing real is read or written.
import { afterEach, beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { ApiError } from '../web/src/api.ts';
import { connection } from '../web/src/connection.ts';
import { unsaved } from '../web/src/unsaved.ts';
import { addNote, forgetNotes, readNotes } from '../web/src/held-notes.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const quickFile: string = '../web/src/quickadd.tsx';
const uiFile: string = '../web/src/ui.tsx';
const toastFile: string = '../web/src/toast.tsx';
const { Login, Offline } = await import(appFile);
const { KindPicker, QuickAdd, QuickAddDialog, quickAddFailure, NOT_REACHED, KEPT } = await import(quickFile);
const { Button, Logo } = await import(uiFile);
const { ToastHost, dismiss } = await import(toastFile);

const NOTES = 'kaiju-held-notes';
const REMOVED = 'kaiju-held-notes-removed';
const SWITCH = 'kaiju-offline-notes-on';
const SEEN = 'It stays on this phone or computer until you add it to a project. Nothing is sent until then. Anyone using this device can see it.';

/** Device storage that lives in a Map, put in place of the browser's for each test. */
class MapStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
let local: MapStorage, session: MapStorage;
const real = { localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') };
beforeEach(() => {
  local = new MapStorage(); session = new MapStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true, writable: true });
});
afterEach(() => {
  for (const [name, d] of Object.entries(real)) { if (d) Object.defineProperty(globalThis, name, d); else delete (globalThis as any)[name]; }
  connection.report(true);
});

const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const settle = () => act(async () => { await new Promise<void>((done) => setTimeout(done, 0)); });
const keep = (text: string) => { const r = addNote({ text, kind: 'feature' }); assert.ok(r.ok); };
const stored = () => readNotes().notes;
/** Whether a node sits inside a node with this name. */
const inside = (n: FakeNode | null, name: string): boolean => !!n?.parentNode && (n.parentNode.nodeName === name || inside(n.parentNode, name));

// ---------------------------------------------------------------- (4) the Offline screen

/** The Offline screen as it was before this setting existed: it must not change while the setting is off and nothing is kept. */
function offlineBefore() {
  const logo = renderToStaticMarkup(createElement(Logo));
  const retry = renderToStaticMarkup(createElement(Button, { variant: 'primary', className: 'min-h-11 w-full', disabled: false }, 'Try again'));
  return '<main class="flex min-h-full items-center justify-center p-4"><div class="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-panel p-6 shadow-sm">'
    + `<div class="flex items-center gap-3">${logo}<div class="text-lg font-semibold">Kaiju Planner</div></div>`
    + '<h1 class="text-xl font-semibold tracking-tight">Can&#x27;t reach your planner</h1>'
    + '<p class="text-muted">Your projects can&#x27;t be shown until this device can connect to it.</p>'
    + '<ul class="list-disc space-y-1 pl-5"><li>Check that this device is online.</li><li>If your planner only works on your home network or a VPN, connect to that first.</li>'
    + '<li>Check that the computer or server running your planner is on. After an update or restart, wait a minute.</li></ul>'
    + `${retry}<p role="status" class="text-sm text-muted"></p></div></main>`;
}
const offline = () => renderToStaticMarkup(createElement(Offline, { onRetry: async () => {} }));

test('offline screen: with the setting off and nothing kept, it is exactly as before', () => {
  assert.equal(offline(), offlineBefore());
  local.setItem(SWITCH, '0');
  assert.equal(offline(), offlineBefore(), 'only "1" means on');
});

test('offline screen: with the setting on, a box to write an idea, a finger-sized Keep and who can see it', () => {
  local.setItem(SWITCH, '1');
  const html = offline();
  const input = html.match(/<input[^>]*>/g) ?? [];
  assert.equal(input.length, 1);
  assert.match(input[0], /aria-label="Your idea"/);
  assert.doesNotMatch(input[0], /maxlength/i, 'long text is refused with a message, never cut');
  assert.match(html, /<button[^>]*class="[^"]*\bmin-h-11\b[^"]*"[^>]*>Keep on this device<\/button>/);
  assert.ok(html.includes(SEEN));
  assert.ok(html.indexOf('Keep on this device') < html.indexOf('Try again'), 'above Try again');
});

test('offline screen: notes already kept are listed even with the setting off, and nothing can be written', () => {
  keep('Ask about bulk prices'); keep('  Dark mode for the shop  ');
  const html = offline();
  assert.ok(html.includes('Kept on this device (2)'));
  assert.ok(html.indexOf('Ask about bulk prices') < html.indexOf('  Dark mode for the shop  '), 'in the order written, as typed');
  assert.doesNotMatch(html, /<input/);
  assert.doesNotMatch(html, /Keep on this device<\/button>/);
});

test('offline screen: Keep stores the words as typed, empties the box and lists it; a refusal keeps the words', async (t) => {
  local.setItem(SWITCH, '1');
  const page = await draw(t, createElement(Offline, { onRetry: async () => {} }), () => ({}));
  const input = () => page.all().find((n) => n.nodeName === 'INPUT')!;
  const status = () => page.all().filter((n) => n.attributes.role === 'status').map((n) => n.textContent).join('|');
  const type = (text: string) => act(async () => { input().value = text; props(input()).onChange({ target: { value: text } }); });
  const submit = () => act(async () => { props(page.all().find((n) => n.nodeName === 'FORM')!).onSubmit({ preventDefault() {} }); });

  await type('   ');
  await submit();
  assert.match(status(), /There is nothing to keep: the box is empty\./);
  assert.equal(stored().length, 0);

  const long = 'x'.repeat(2001);
  await type(long);
  await submit();
  assert.match(status(), /This is too long to keep here/);
  assert.equal(props(input()).value, long, 'the words stay in the box');
  assert.equal(stored().length, 0);

  await type('  Garden: a rain sensor 🌧 for the pump ');
  await submit();
  assert.deepEqual(stored().map((n) => [n.text, n.kind, n.tried]), [['  Garden: a rain sensor 🌧 for the pump ', 'feature', undefined]], 'never tried, so never taken for one already added');
  assert.match(status(), /Kept\. Add it when you're connected again\./);
  assert.equal(props(input()).value, '');
  assert.ok(page.textContent.includes('Kept on this device (1)'));
});

// ---------------------------------------------------------------- (5) Quick add's Keep

test('quick add failure: Keep is offered only with the setting on and the planner out of reach', () => {
  assert.equal(quickAddFailure(new ApiError(0, { error: 'x' }), true, false), 'keep');
  assert.equal(quickAddFailure(new ApiError(502, null), true, true), 'keep', 'a proxy answering for a planner that is down');
  assert.equal(quickAddFailure(new ApiError(400, { error: 'x' }), true, false), 'message');
  assert.equal(quickAddFailure(new ApiError(500, { error: 'x' }), true, false), 'message');
  assert.equal(quickAddFailure(new ApiError(0, { error: 'x' }), false, true), 'message', 'setting off');
  assert.equal(quickAddFailure(new Error('x'), true, false), 'message');
});

const PROJECT = { id: 'p1', kind: 'project', title: 'Garden' };
const PARTS = [{ id: 'c1', kind: 'part', title: 'Watering', data: {} }];

/** Draws Quick add in a project, with a planner that cannot be reached for adding. Toasts are shown alongside. */
async function quickAdd(t: TestContext, dialog: boolean) {
  const page: any = new FakeNode(9, '#document', null);
  page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
  page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
  Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  let adds = 0;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') { adds++; throw new TypeError('Failed to fetch'); }
    return new Response(JSON.stringify(url.includes('kind=part') ? PARTS : []));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  const ctl: { show?: (on: boolean) => void } = {};
  function Host() {
    const [on, setOn] = useState(true); ctl.show = setOn;
    const form = dialog ? createElement(QuickAddDialog, { open: true, onClose: () => {} }) : createElement(QuickAdd, { partId: 'c1' });
    return createElement(MemoryRouter, null, createElement(ToastHost),
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: PROJECT } }) }, createElement(Route, { path: '*', element: on ? form : null }))));
  }
  let unmounted = false;
  t.after(async () => { if (!unmounted) await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 200; i++) dismiss(i); });
  await act(async () => root.render(createElement(Host)));
  await settle();
  const all = (): FakeNode[] => box.all();
  const input = () => all().find((n) => n.nodeName === 'INPUT')!;
  const toasts = () => all().filter((n) => n.attributes.role === 'alert' || (n.attributes.role === 'status' && n.nodeName === 'DIV')).map((n) => n.firstChild!.textContent);
  return {
    input, toasts, adds: () => adds,
    async type(text: string) { await act(async () => { props(input()).onChange({ target: { value: text } }); }); },
    async add() { await act(async () => { props(all().find((n) => n.nodeName === 'FORM')!).onSubmit({ preventDefault() {} }); }); await settle(); },
    async keep() {
      const button = all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Keep on this device');
      assert.ok(button, 'Keep on this device is offered');
      await act(async () => { await props(button).onClick(); });
    },
    async choosePart(id: string) { await act(async () => { props(all().find((n) => n.nodeName === 'SELECT')!).onChange({ target: { value: id } }); }); },
    async leave() { await act(async () => ctl.show!(false)); },
    async unmount() { unmounted = true; await act(async () => root.unmount()); },
  };
}

for (const dialog of [false, true]) {
  const where = dialog ? 'the Quick add window' : 'the one-line Quick add';
  test(`${where}: Keep keeps the words in the box when it is pressed, untrimmed, and the form is no longer unsaved`, async (t) => {
    local.setItem(SWITCH, '1');
    const q = await quickAdd(t, dialog);
    if (dialog) await q.choosePart('c1');
    await q.type('A rain sensor');
    await q.add();
    assert.equal(q.adds(), 1);
    assert.deepEqual(q.toasts(), [NOT_REACHED]);
    assert.equal(props(q.input()).value, 'A rain sensor', 'nothing is lost when adding fails');
    await q.type('  A rain sensor for the pump, checked hourly  ');
    await q.keep();
    const [note] = stored();
    assert.equal(note.text, '  A rain sensor for the pump, checked hourly  ', 'the words in the box now, exactly');
    assert.equal(note.kind, 'feature');
    assert.equal(note.project_id, 'p1');
    assert.equal(note.project_title, 'Garden');
    assert.equal(note.part_id, 'c1');
    if (dialog) assert.equal(note.part_title, 'Watering');
    assert.ok(note.tried && Math.abs(Date.parse(note.tried) - Date.now()) < 60_000, 'marked as tried now');
    assert.equal(props(q.input()).value, '');
    assert.equal(unsaved.mustAsk({ by: 'leaving the app' }), false, 'nothing left to ask about');
    assert.deepEqual(q.toasts(), [KEPT]);
  });

  test(`${where}: Keep with an emptied box is refused and keeps nothing`, async (t) => {
    local.setItem(SWITCH, '1');
    const q = await quickAdd(t, dialog);
    await q.type('Wrong idea');
    await q.add();
    await q.type('');
    await q.keep();
    assert.equal(local.getItem(NOTES), null);
    assert.deepEqual(q.toasts(), ['There is nothing to keep: the box is empty.']);
  });

  test(`${where}: with the setting off, only the planner's message is shown`, async (t) => {
    const q = await quickAdd(t, dialog);
    await q.type('An idea');
    await q.add();
    assert.equal(q.toasts().length, 1);
    assert.notEqual(q.toasts()[0], NOT_REACHED);
    assert.match(q.toasts()[0], /Can't reach your planner/);
  });
}

test('the one-line Quick add: the next try and leaving the page take away the earlier failure message', async (t) => {
  local.setItem(SWITCH, '1');
  const q = await quickAdd(t, false);
  await q.type('First');
  await q.add();
  await q.add();
  assert.equal(q.adds(), 2);
  assert.deepEqual(q.toasts(), [NOT_REACHED], 'one message, for the latest try');
  await q.leave();
  assert.deepEqual(q.toasts(), [], 'gone with the page, so Keep cannot save words that were left behind');
  assert.equal(local.getItem(NOTES), null);
});

test('the Quick add window: closing it for good takes away its failure message', async (t) => {
  local.setItem(SWITCH, '1');
  const q = await quickAdd(t, true);
  await q.type('First');
  await q.add();
  assert.deepEqual(q.toasts(), [NOT_REACHED]);
  await q.leave();
  assert.deepEqual(q.toasts(), []);
});

// ---------------------------------------------------------------- (7) the Login screen

const loggedOut = (url: string) => (url.includes('/auth/status') ? { passwordSet: true, loggedIn: false, minPassword: 8 } : { ok: true });
const button = (page: FakeNode, name: string) => page.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);

test('login screen: notes still kept here are counted, with Remove outside the password form', async (t) => {
  keep('First idea'); keep('Second idea');
  const page = await draw(t, createElement(Login, { onDone: () => {} }), loggedOut);
  assert.ok(page.textContent.includes('2 notes you wrote are still kept on this device. Anyone using it can see them.'));
  const remove = button(page, 'Remove them from this device');
  assert.ok(remove);
  assert.equal(inside(remove, 'FORM'), false, 'never sends the password');
  assert.equal(remove.attributes.type, 'button');
  assert.match(remove.attributes.class, /(^| )min-h-11( |$)/);
  assert.equal(page.textContent.includes('First idea'), false, 'the words themselves are not shown');
});

test('login screen: no box with nothing kept, and none when the login ran out, which reads no storage at all', async (t) => {
  const none = await draw(t, createElement(Login, { onDone: () => {} }), loggedOut);
  assert.equal(none.textContent.includes('this device'), false);
  keep('An idea');
  const touched: string[] = [];
  const trap = new Proxy({}, { get(_, key) { touched.push(String(key)); throw new Error('storage used'); } });
  Object.defineProperty(globalThis, 'localStorage', { value: trap, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: trap, configurable: true, writable: true });
  const ranOut = await draw(t, createElement(Login, { ranOut: { typed: false }, onDone: () => {} }), loggedOut);
  assert.equal(ranOut.textContent.includes('this device'), false);
  assert.deepEqual(touched, []);
});

test('login screen: Remove moves them aside for Undo, Undo puts them back in order', async (t) => {
  keep('First idea'); keep('Second idea');
  const page = await draw(t, createElement(Login, { onDone: () => {} }), loggedOut);
  await act(async () => props(button(page, 'Remove them from this device')!).onClick());
  assert.equal(local.getItem(NOTES), null, 'gone from the device');
  assert.deepEqual(JSON.parse(session.getItem(REMOVED)!).map((n: { text: string }) => n.text), ['First idea', 'Second idea']);
  assert.ok(page.textContent.includes('2 notes were removed from this device.'));
  const undo = button(page, 'Undo');
  assert.ok(undo && inside(undo, 'FORM') === false);
  assert.match(undo.attributes.class, /(^| )min-h-11( |$)/);
  await act(async () => props(undo).onClick());
  assert.deepEqual(stored().map((n) => n.text), ['First idea', 'Second idea']);
  assert.equal(session.getItem(REMOVED), null);
  assert.ok(page.textContent.includes('2 notes you wrote are still kept on this device.'));
});

test('login screen: after Remove, logging in clears the copy kept for Undo', async (t) => {
  keep('First idea'); keep('Second idea');
  let done = 0;
  const page = await draw(t, createElement(Login, { onDone: () => { done++; } }), loggedOut);
  await act(async () => props(button(page, 'Remove them from this device')!).onClick());
  assert.notEqual(session.getItem(REMOVED), null);
  const pw = page.all().find((n) => n.nodeName === 'INPUT')!;
  await act(async () => props(pw).onChange({ target: { value: 'correct horse' } }));
  await act(async () => { await props(page.all().find((n) => n.nodeName === 'FORM')!).onSubmit({ preventDefault() {} }); });
  assert.equal(done, 1);
  assert.equal(session.getItem(REMOVED), null);
});

test('login screen: a reload after Remove still offers Undo, from this tab only', async (t) => {
  keep('An idea');
  assert.deepEqual(forgetNotes(), { ok: true, count: 1 });
  const page = await draw(t, createElement(Login, { onDone: () => {} }), loggedOut);
  assert.ok(page.textContent.includes('1 note was removed from this device.'));
  assert.ok(button(page, 'Undo'));
});

// ---------------------------------------------------------------- (9) one "What to add" choice

test('what to add: quickadd.tsx draws one radio group, KindPicker, used by both Quick add forms', () => {
  const source = readFileSync(new URL('../web/src/quickadd.tsx', import.meta.url), 'utf8');
  assert.equal(source.match(/role="radiogroup"/g)?.length, 1);
  assert.match(source, /export function KindPicker\(/);
  assert.match(source, /export async function createQuick\(/);
  assert.equal(source.match(/<KindPicker /g)?.length, 2, 'QuickAdd and QuickAddDialog');
});

test('what to add: KindPicker keeps the arrow keys and fills the width only when asked', async (t) => {
  let chosen = '';
  const page = await draw(t, createElement(KindPicker, { kinds: ['feature', 'issue', 'task'], value: 'feature', onChange: (k: string) => { chosen = k; } }), () => ({}));
  const radios = page.all().filter((n) => n.attributes.role === 'radio');
  assert.deepEqual(radios.map((n) => n.textContent), ['Idea', 'Issue', 'Task']);
  assert.deepEqual(radios.map((n) => n.attributes.tabindex), ['0', '-1', '-1'], 'one Tab stop');
  const key = (key: string) => props(radios[0]).onKeyDown({ key, preventDefault() {} });
  await act(async () => key('ArrowRight')); assert.equal(chosen, 'issue');
  await act(async () => key('End')); assert.equal(chosen, 'task');
  await act(async () => key('ArrowLeft')); assert.equal(chosen, 'task', 'wraps round from the first');
  assert.doesNotMatch(radios[0].attributes.class, /flex-1/);
  const wide = renderToStaticMarkup(createElement(KindPicker, { kinds: ['feature', 'issue'], value: 'issue', onChange: () => {}, fill: true }));
  assert.match(wide, /role="radio"[^>]*class="[^"]*flex-1/);
});
