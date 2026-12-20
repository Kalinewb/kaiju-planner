// Send to Kaiju, on the Offline screen: words shared from another app fill the box (with their details under it, also when
// "Write ideas without a connection" is off), Keep stores them as a note and empties the slot, a share that is too long
// stays where it is, and kept details show in the "Kept on this device" list and in the bar's panel.
import { afterEach, beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { connection } from '../web/src/connection.ts';
import { addNote, readNotes } from '../web/src/held-notes.ts';
import { clearShare, pickUp, readShare } from '../web/src/share-slot.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const appFile: string = '../web/src/App.tsx';
const barFile: string = '../web/src/held-notes-bar.tsx';
const { Offline } = await import(appFile);
const { HeldNotesBar } = await import(barFile);

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });

const SWITCH = 'kaiju-offline-notes-on';
const SLOT = 'kaiju-share';
const RACK = { title: 'Spice rack', text: 'Worth a look', url: 'https://example.com/rack' };
const RACK_DETAILS = 'Spice rack\n\nWorth a look\n\nhttps://example.com/rack';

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
  clearShare();
});
afterEach(() => {
  for (const [name, d] of Object.entries(real)) { if (d) Object.defineProperty(globalThis, name, d); else delete (globalThis as any)[name]; }
  connection.report(true);
});

const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const share = (words: { title?: string; text?: string; url?: string }) => local.setItem(SLOT, JSON.stringify({ title: '', text: '', url: '', ...words, at: Date.now() }));

/** The Offline screen at an address, inside a router, as the app draws it. */
async function open(t: TestContext, address: string) {
  const router = createMemoryRouter([{ path: '*', element: createElement(function Screen() {
    // The stand-in page has no address of its own: say which one the screen is at.
    const search = new URL(address, 'http://x').search;
    (globalThis as any).window.location = { search };
    return createElement(Offline, { onRetry: async () => {} });
  }) }], { initialEntries: [address] });
  const page = await draw(t, createElement(RouterProvider, { router }), () => ({}));
  const box = () => page.all().find((n) => n.nodeName === 'INPUT');
  const details = () => page.all().find((n) => n.nodeName === 'TEXTAREA');
  const status = () => page.all().filter((n) => n.attributes.role === 'status').map((n) => n.textContent).join('|');
  const press = () => act(async () => { props(page.all().find((n) => n.nodeName === 'FORM')!).onSubmit({ preventDefault() {} }); });
  return { page, router, box, details, status, press };
}

test('offline share: ?from=share-kept shows one filled box with the details under it, with the switch off', async (t) => {
  share(RACK);
  const s = await open(t, '/idea?from=share-kept');
  assert.equal(local.getItem(SWITCH), null, 'the switch is off');
  assert.equal(s.page.all().filter((n) => n.nodeName === 'INPUT').length, 1);
  assert.equal(props(s.box()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.ok(s.page.all().indexOf(s.details()!) > s.page.all().indexOf(s.box()!), 'the details are under the box');
});

test('offline share: ?from=share itself, the address while the words are being picked up, shows the box with the switch off', async (t) => {
  share(RACK);
  const s = await open(t, '/idea?from=share');
  assert.equal(s.page.all().filter((n) => n.nodeName === 'INPUT').length, 1);
  assert.equal(props(s.box()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  await s.press();
  assert.equal(readNotes().notes[0]?.details, RACK_DETAILS);
  assert.equal(readShare(), null);
  assert.equal(s.router.state.location.pathname + s.router.state.location.search, '/idea');
});

/** A service worker that answers only when told to. */
function fakeWorker() {
  const heard = new Set<(e: MessageEvent) => void>();
  return {
    send: (data: object) => act(async () => { for (const f of heard) f({ data } as MessageEvent); }),
    worker: { ready: Promise.resolve(), controller: { postMessage() {} }, addEventListener: (_: string, f: any) => heard.add(f), removeEventListener: (_: string, f: any) => heard.delete(f) } as any,
  };
}
const LOST = /The words you shared did not reach this screen\. When you are connected again, open Kaiju, then share them again\./;

test('offline share: with the switch off, waiting for the words says so, and when none come it says they did not arrive', async (t) => {
  let giveUp = () => {};
  const asked = pickUp({ worker: fakeWorker().worker, later: (fn) => { giveUp = fn; return () => {}; } });
  const s = await open(t, '/idea?from=share');
  assert.match(s.status(), /Picking up what you shared…/);
  assert.doesNotMatch(s.page.textContent, LOST, 'not lost while still waiting');
  assert.equal(s.box(), undefined, 'no box to write in with the switch off');
  await act(async () => { giveUp(); assert.equal(await asked, 'lost'); });
  assert.doesNotMatch(s.status(), /Picking up/);
  assert.match(s.page.textContent, LOST);
  assert.match(s.page.all().find((n) => n.attributes.role === 'alert')?.textContent ?? '', LOST, 'read out as an alert');
});

test('offline share: words that arrive while the screen waits fill the box', async (t) => {
  const w = fakeWorker();
  const asked = pickUp({ worker: w.worker, later: () => () => {}, replace: () => {} });
  const s = await open(t, '/idea?from=share');
  assert.equal(s.box(), undefined);
  await w.send({ type: 'share', ...RACK });
  assert.equal(await asked, 'kept');
  assert.equal(props(s.box()!).value, 'Spice rack');
  assert.equal(props(s.details()!).value, RACK_DETAILS);
  assert.doesNotMatch(s.page.textContent, LOST);
});

test('offline share: words this device would not store stay in the box, say so, and can still be kept', async (t) => {
  const w = fakeWorker();
  const full = { getItem: () => null, setItem() { throw new Error('full'); }, removeItem() {} };
  const asked = pickUp({ worker: w.worker, storage: full, later: () => () => {}, replace: () => {} });
  await w.send({ type: 'share', ...RACK });
  assert.equal(await asked, 'unkept');
  const s = await open(t, '/idea?from=share');
  assert.equal(props(s.box()!).value, 'Spice rack');
  assert.match(s.page.textContent, /This device could not store these words\. They are only on this screen until you press Keep, so copy them before you leave\./);
  assert.doesNotMatch(s.page.textContent, LOST);
  await s.press();
  assert.deepEqual(readNotes().notes.map((n) => [n.text, n.details]), [['Spice rack', RACK_DETAILS]]);
  assert.equal(readShare(), null);
});

test('offline share: with the switch off, once the shared words are kept there is no box left to write new ones', async (t) => {
  share(RACK);
  const s = await open(t, '/idea?from=share');
  await s.press();
  assert.equal(s.box(), undefined, 'no box once the share is kept');
  assert.equal(s.page.all().find((n) => n.nodeName === 'FORM'), undefined);
  assert.match(s.status(), /Kept\. Add it when you're connected again\./);
  assert.doesNotMatch(s.page.textContent, LOST, 'kept words are not missing');
});

test('offline share: with the switch on, the box stays for a new idea after the shared words are kept', async (t) => {
  local.setItem(SWITCH, '1');
  share(RACK);
  const s = await open(t, '/idea?from=share');
  await s.press();
  assert.equal(props(s.box()!).value, '');
  assert.equal(s.details(), undefined);
  assert.doesNotMatch(s.page.textContent, LOST);
});

test('offline share: no shared words and the switch off leaves no box', async (t) => {
  const s = await open(t, '/idea?from=share-kept');
  assert.equal(s.box(), undefined);
});

test('offline share: Keep stores the note with its details, empties the slot and the address, and the address change reaches the router', async (t) => {
  share(RACK);
  const s = await open(t, '/idea?from=share-kept');
  await s.press();
  assert.deepEqual(readNotes().notes.map((n) => [n.text, n.details, n.kind]), [['Spice rack', RACK_DETAILS, 'feature']]);
  assert.equal(readShare(), null);
  assert.equal(local.getItem(SLOT), null);
  assert.equal(s.router.state.location.pathname + s.router.state.location.search, '/idea', 'the router no longer says something was shared');
  assert.match(s.status(), /Kept\. Add it when you're connected again\./);
  assert.ok(s.page.textContent.includes('Kept on this device (1)'));
  assert.ok(s.page.textContent.includes(RACK_DETAILS), 'the list shows the details');
});

test('offline share: a share over 2,000 characters says why and stays in the box and the slot', async (t) => {
  share({ text: 'y'.repeat(2500) });
  const s = await open(t, '/idea?from=share-kept');
  assert.ok(props(s.box()!).value.length > 0, 'the words fill the box');
  const typed = props(s.box()!).value;
  await s.press();
  assert.match(s.status(), /This is too long to keep here/);
  assert.equal(readNotes().notes.length, 0);
  assert.notEqual(readShare(), null, 'still in the slot');
  assert.equal(props(s.box()!).value, typed, 'still in the box');
  assert.equal(s.router.state.location.search, '?from=share-kept', 'the address is unchanged');
});

test('offline share: an ordinary visit with the switch on still writes an idea with no details box', async (t) => {
  local.setItem(SWITCH, '1');
  const s = await open(t, '/');
  assert.equal(props(s.box()!).value ?? '', '');
  assert.equal(s.details(), undefined);
});

test('offline share: details show under the text in the kept list and in the bar', async (t) => {
  assert.ok(addNote({ text: 'Spice rack', kind: 'feature', details: RACK_DETAILS }).ok);
  assert.ok(addNote({ text: 'Plain note', kind: 'feature' }).ok);
  const offline = await open(t, '/');
  assert.ok(offline.page.textContent.includes(RACK_DETAILS));
  const bar = await draw(t, createElement(RouterProvider, { router: createMemoryRouter([{ path: '*', element: createElement(HeldNotesBar) }]) }), () => []);
  const add = bar.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Add them')!;
  await act(async () => props(add).onClick());
  assert.ok(bar.textContent.includes(RACK_DETAILS), 'the panel shows the details');
});
