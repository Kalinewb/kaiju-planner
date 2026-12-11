// When the page is left or hidden, every QA edit the planner has not answered is held on this device, whatever its size:
// a large checklist is too big for the browser to finish sending as the page closes, and a small save may not arrive
// either. The copy goes as soon as the planner answers; otherwise it is sent the next time Kaiju opens, and removed then.
// If the planner already has it by then, it is dropped without a word. Logging out removes it too.
import { beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Fragment, act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';
import { fitsKeepalive } from '../web/src/api.ts';
import { createKept, qaKept } from '../web/src/qa-kept.ts';
import { warnBeforeUnload } from '../web/src/unsaved.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!new URL(url).pathname.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => { stored.set(k, v); },
    removeItem: (k: string) => { stored.delete(k); },
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() { return stored.size; },
  },
});
beforeEach(() => stored.clear());

/** A fresh copy of the saving code, as a newly opened page has. */
let visits = 0;
const visit = () => import(`../web/src/page-saves.ts?visit=${++visits}`) as Promise<typeof import('../web/src/page-saves.ts')>;
/** What an earlier page left is no longer this tab's: the next page is a new one. */
const reopened = () => { for (const [k, v] of [...stored]) { stored.delete(k); stored.set(k.replace(/:[^:]+:/, ':earlier:'), v); } };
const wait = () => new Promise<void>((done) => setTimeout(done, 20));

const checks = (n: number, state = 'todo') => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, text: `Check ${i} `.padEnd(250, 'x'), state, note: '' }));
const checklist = (n = 100) => ({ id: 'q1', project_id: 'p1', kind: 'qa', title: 'Release', data: { name: 'Release', notes: '', items: JSON.stringify(checks(n)) }, updated_at: '2026-01-01T00:00:00.000Z' }) as any;
/** Small enough for the browser to finish sending as the page closes. */
const SMALL = 5;
const ticked = (id: number, items: string) => JSON.stringify(JSON.parse(items).map((i: any) => (i.id === `i${id}` ? { ...i, state: 'pass' } : i)));
const state = (record: any, id: number) => JSON.parse(record.data.items)[id].state;

/** A planner holding one checklist. While `closing`, no request is answered, as when the page goes before it arrives. */
function planner(t: TestContext, n = 100) {
  const real = globalThis.fetch;
  let clock = 0;
  const server = {
    record: checklist(n), closing: false, sent: [] as { body: any; keepalive?: boolean }[], held: [] as (() => void)[],
    change(data: Record<string, string>) {
      server.record = { ...server.record, data: { ...server.record.data, ...data }, updated_at: `2026-02-01T00:00:${String(++clock).padStart(2, '0')}.000Z` };
      return structuredClone(server.record);
    },
  };
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    server.sent.push({ body, keepalive: init.keepalive });
    if (server.closing) return new Promise<Response>((answer) => { server.held.push(() => answer(reply(body))); });
    return reply(body);
  }) as typeof fetch;
  const reply = (body: any) => {
    if (body.if_updated_at && body.if_updated_at !== server.record.updated_at) return new Response(JSON.stringify({ error: 'Changed.', changed: true, entity: server.record }), { status: 409 });
    return new Response(JSON.stringify(server.change(body.data)));
  };
  t.after(() => { globalThis.fetch = real; });
  return server;
}

/**
 * Opens the checklist, makes `edits` and closes the page within the save delay, before the planner gets them. The app
 * holds what is waiting (LeaveGuard, drawn first) before the checklist screen sends it, so `keep` comes first here too.
 */
async function closeWith(server: ReturnType<typeof planner>, edits: (items: string) => Record<string, string>) {
  const { qaSaves } = await visit();
  const read = structuredClone(server.record);
  qaSaves.seen('p1', [read]);
  server.closing = true;
  qaSaves.save('q1', { data: edits(read.data.items) }, 500);
  qaSaves.keep();
  qaSaves.flush('q1');
  await wait();
  server.closing = false;
  server.sent.length = 0;
  server.held.length = 0;
  reopened();
  return qaSaves;
}

async function openAgain() {
  const next = await visit();
  next.restoreQa(next.qaSaves);
  await wait();
  return next.qaSaves;
}

test('QA large close: the checklist really is over the limit', () => {
  assert.equal(fitsKeepalive(JSON.stringify({ data: { items: checklist().data.items } })), false);
});

test('QA large close: a tick survives closing the page, and the copy on the device goes once sent', async (t) => {
  const server = planner(t);
  const first = await closeWith(server, (items) => ({ items: ticked(3, items) }));
  assert.equal(state(server.record, 3), 'todo');
  assert.equal(stored.size, 1);
  assert.equal(first.mustAsk(), true); // closing or reloading a tab still asks
  const saves = await openAgain();
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(saves.mustAsk(), false);
  assert.equal(stored.size, 0);
});

test('QA large close: checks changed elsewhere meanwhile are joined, not written over', async (t) => {
  const server = planner(t);
  await closeWith(server, (items) => ({ items: ticked(3, items) }));
  server.change({ items: ticked(7, server.record.data.items) });
  await openAgain();
  assert.deepEqual([state(server.record, 3), state(server.record, 7)], ['pass', 'pass']);
  assert.equal(stored.size, 0);
});

test('QA large close: notes changed elsewhere meanwhile are not written over, and the edit stays', async (t) => {
  const server = planner(t);
  await closeWith(server, (items) => ({ items: ticked(3, items), notes: 'Mine' }));
  server.change({ notes: 'Theirs' });
  const saves = await openAgain();
  assert.equal(server.record.data.notes, 'Theirs');
  assert.equal(saves.state('q1'), 'conflict');
  assert.equal(stored.size, 1);
  await saves.keepCopy('q1', async (data) => ({ ...server.record, id: 'q2', data }));
  await wait();
  assert.equal(stored.size, 0);
});

test('QA large close: if it cannot be sent next time either, it stays held', async (t) => {
  const server = planner(t);
  await closeWith(server, (items) => ({ items: ticked(3, items) }));
  const up = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
  await openAgain();
  assert.equal(stored.size, 1);
  globalThis.fetch = up;
  reopened();
  await openAgain();
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(stored.size, 0);
});

test('QA large close: a small edit is held too until the planner answers, and sent next time if it never arrived', async (t) => {
  const server = planner(t, SMALL);
  await closeWith(server, (items) => ({ items: ticked(3, items), notes: 'Short' }));
  assert.equal(stored.size, 1);
  await openAgain();
  assert.deepEqual([state(server.record, 3), server.record.data.notes], ['pass', 'Short']);
  assert.equal(stored.size, 0);
});

test('QA large close: leaving within the save delay sends the edit at once, and holds it, small or large, until answered', async (t) => {
  const server = planner(t);
  const { qaSaves } = await visit();
  qaSaves.seen('p1', [structuredClone(server.record)]);
  server.closing = true;
  // Nothing else sends it: the page goes while the 500 ms delay is still running.
  qaSaves.save('q1', { data: { notes: 'Short' } }, 500);
  qaSaves.keep();
  assert.deepEqual(server.sent, [{ body: { data: { notes: 'Short' } }, keepalive: true }]);
  assert.equal(stored.size, 1);
  server.held.splice(0).forEach((answer) => answer());
  await wait();
  assert.equal(stored.size, 0);
  server.sent.length = 0;

  qaSaves.save('q1', { data: { items: ticked(3, server.record.data.items) } }, 500);
  qaSaves.keep();
  assert.equal(server.sent.length, 1);
  assert.equal(server.sent[0].keepalive, false);
  assert.equal(stored.size, 1);
  server.held.splice(0).forEach((answer) => answer());
  await wait();
  assert.equal(stored.size, 0);
});

test('QA large close: a small edit that failed offline stays held when the page is hidden, and is sent next time', async (t) => {
  const server = planner(t, SMALL);
  const { qaSaves } = await visit();
  qaSaves.seen('p1', [structuredClone(server.record)]);
  const up = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
  qaSaves.save('q1', { data: { items: ticked(3, server.record.data.items) } });
  await wait();
  assert.equal(qaSaves.state('q1'), 'error');
  assert.equal(stored.size, 0); // nothing is stored while the page is in use
  qaSaves.keep(); // tries again, and that fails too
  assert.equal(stored.size, 1);
  await wait();
  assert.equal(qaSaves.state('q1'), 'error');
  assert.equal(stored.size, 1);
  globalThis.fetch = up;
  reopened();
  await openAgain();
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(stored.size, 0);
});

test('QA large close: a small edit answered after the page was hidden leaves nothing stored, and its copy was made on the version the planner had', async (t) => {
  const server = planner(t, SMALL);
  const { qaSaves } = await visit();
  const read = structuredClone(server.record);
  qaSaves.seen('p1', [read]);
  server.closing = true;
  qaSaves.save('q1', { data: { items: ticked(3, read.data.items) } });
  assert.equal(server.sent.length, 1); // already on its way when the page is hidden
  qaSaves.keep();
  assert.equal(server.sent.length, 1); // not sent twice
  const [copy] = [...stored.values()].map((v) => JSON.parse(v));
  assert.equal(copy.base.updated_at, read.updated_at);
  assert.equal(JSON.parse(copy.edits.items)[3].state, 'pass');
  server.closing = false;
  server.held.splice(0).forEach((answer) => answer());
  await wait();
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(stored.size, 0);
});

test('QA large close: if the save sent as the page closed did arrive, the copy is dropped on the next open without sending it again or a message', async (t) => {
  for (const n of [SMALL, 100]) {
    stored.clear();
    const server = planner(t, n);
    const items = ticked(3, server.record.data.items);
    await closeWith(server, () => ({ items, notes: 'Mine' }));
    assert.equal(stored.size, 1);
    // The planner got it just as the page closed, but the answer never came back.
    server.change({ items, notes: 'Mine' });
    const arrived = server.record.updated_at;
    const saves = await openAgain();
    assert.equal(server.record.updated_at, arrived); // nothing written again
    assert.ok(server.sent.every(({ body }) => body.if_updated_at)); // only asked on the version it was made on
    assert.deepEqual([saves.state('q1'), saves.error('q1'), saves.mustAsk()], ['idle', '', false]);
    assert.equal(stored.size, 0);
  }
});

/**
 * Makes `first` and sends it, then `then` while that save is still on its way, and closes the page. The planner gets
 * `first`, but its answer never comes back.
 */
async function arrivesUnanswered(server: ReturnType<typeof planner>, first: (items: string) => Record<string, string>, then: (items: string) => Record<string, string>) {
  const { qaSaves } = await visit();
  const read = structuredClone(server.record);
  qaSaves.seen('p1', [read]);
  server.closing = true;
  qaSaves.save('q1', { data: first(read.data.items) });
  qaSaves.save('q1', { data: then(read.data.items) }, 500);
  qaSaves.keep();
  assert.equal(server.sent.length, 1); // the second waits for the first, which never answers
  server.change(server.sent[0].body.data);
  await wait();
  server.closing = false;
  server.sent.length = 0;
  server.held.length = 0;
  assert.equal(stored.size, 1);
  reopened();
}

test('QA large close: undoing a tick whose save arrived unanswered as the page closed is kept, without a message', async (t) => {
  const server = planner(t, SMALL);
  await arrivesUnanswered(server, (items) => ({ items: ticked(3, items) }), (items) => ({ items }));
  assert.equal(state(server.record, 3), 'pass'); // the tick reached the planner
  const saves = await openAgain();
  assert.equal(state(server.record, 3), 'todo'); // the untick was not lost to it
  assert.deepEqual([saves.state('q1'), saves.error('q1'), saves.mustAsk()], ['saved', '', false]);
  assert.equal(stored.size, 0);
});

test('QA large close: notes typed on after a part of them arrived unanswered are saved, not called changed elsewhere', async (t) => {
  const server = planner(t, SMALL);
  await arrivesUnanswered(server, () => ({ notes: 'abc' }), () => ({ notes: 'abcdef' }));
  assert.equal(server.record.data.notes, 'abc');
  const saves = await openAgain();
  assert.equal(server.record.data.notes, 'abcdef');
  assert.deepEqual([saves.state('q1'), saves.error('q1'), saves.mustAsk()], ['saved', '', false]);
  assert.equal(stored.size, 0);
});

test('QA large close: notes changed elsewhere after the unanswered save still stop the late send', async (t) => {
  const server = planner(t, SMALL);
  await arrivesUnanswered(server, (items) => ({ items: ticked(3, items), notes: 'abc' }), (items) => ({ items, notes: 'abcdef' }));
  server.change({ items: ticked(1, server.record.data.items), notes: 'Theirs' });
  const saves = await openAgain();
  assert.equal(server.record.data.notes, 'Theirs'); // nothing written over
  assert.equal(saves.state('q1'), 'conflict');
  assert.equal(stored.size, 1);
});

test('QA large close: a held copy with no list of sent values is still sent', async (t) => {
  const server = planner(t, SMALL);
  qaKept.put('q1', { base: checklist(SMALL), edits: { notes: 'Old copy' } });
  const [key] = stored.keys();
  const { sent: _sent, ...older } = JSON.parse(stored.get(key)!);
  stored.set(key, JSON.stringify({ ...older, sent: 'not a list' }));
  reopened();
  await openAgain();
  assert.equal(server.record.data.notes, 'Old copy');
  assert.equal(stored.size, 0);
});

test('QA large close: a page that was only hidden removes its copy when the save is answered', async (t) => {
  const server = planner(t);
  const { qaSaves } = await visit();
  qaSaves.seen('p1', [structuredClone(server.record)]);
  qaSaves.save('q1', { data: { items: ticked(3, server.record.data.items) } });
  qaSaves.keep();
  assert.equal(stored.size, 1);
  await wait();
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(stored.size, 0);
});

test('QA large close: logging out removes what is held and holds nothing more', () => {
  const kept = createKept(() => localStorage, 'out');
  kept.put('q1', { base: checklist(), edits: { notes: 'a' } });
  stored.set('kaiju-theme', 'dark');
  kept.clear();
  kept.put('q1', { base: checklist(), edits: { notes: 'a' } });
  assert.deepEqual([...stored.keys()], ['kaiju-theme']);
  assert.match(readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8'), /forget: \(\) => \{ qaKept\.clear\(\);/);
});

test('QA large close: the app sends what is held when it opens, and holds an edit when it is hidden', async (t) => {
  const server = planner(t);
  qaKept.put('q1', { base: checklist(), edits: { items: ticked(3, checklist().data.items) } });
  reopened();
  const events = () => {
    const on = new Map<string, Set<() => void>>();
    return {
      addEventListener(type: string, f: () => void) { if (!on.has(type)) on.set(type, new Set()); on.get(type)!.add(f); },
      removeEventListener(type: string, f: () => void) { on.get(type)?.delete(f); },
      fire(type: string) { for (const f of [...(on.get(type) ?? [])]) f(); },
    };
  };
  const doc: any = new FakeNode(9, '#document', null);
  const docEvents = events(), tab = events();
  doc.createElement = (name: string) => new FakeNode(1, name.toUpperCase(), doc);
  Object.assign(doc, { addEventListener: docEvents.addEventListener, removeEventListener: docEvents.removeEventListener, visibilityState: 'visible' });
  Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, ...tab }, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const { LeaveGuard } = await import('../web/src/leave-guard.tsx' as string);
  const { qaSaves } = await import('../web/src/page-saves.ts');
  const root = createRoot(doc.createElement('div'));
  const router = createMemoryRouter([{ path: '/', element: createElement(Fragment, null, createElement(LeaveGuard)) }]);
  t.after(async () => { await act(async () => root.unmount()); router.dispose(); });
  await act(async () => { root.render(createElement(RouterProvider, { router })); });
  await act(wait);
  assert.equal(state(server.record, 3), 'pass');
  assert.equal(stored.size, 0);

  server.closing = true;
  qaSaves.save('q1', { data: { items: ticked(4, server.record.data.items) } }, 500);
  docEvents.fire('visibilitychange'); // still visible: nothing to hold
  assert.equal(stored.size, 0);
  doc.visibilityState = 'hidden';
  docEvents.fire('visibilitychange');
  assert.equal(stored.size, 1);
  // Coming back before the page closes: the save is answered and the copy goes.
  server.closing = false;
  server.held.splice(0).forEach((answer) => answer());
  await act(wait);
  assert.equal(state(server.record, 4), 'pass');
  assert.equal(stored.size, 0);
});

test('QA large close: closing or reloading a tab with the edit waiting asks first', async (t) => {
  planner(t).closing = true;
  const { qaSaves } = await visit();
  qaSaves.save('q1', { data: { items: checklist().data.items } });
  let ask = () => {};
  let asked = false;
  warnBeforeUnload({ addEventListener: (_: string, f: any) => { ask = () => f({ preventDefault() { asked = true; } }); }, removeEventListener() {} }, qaSaves);
  ask();
  assert.equal(asked, true);
});
