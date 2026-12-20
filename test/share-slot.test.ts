// The place shared words wait on this device ("Send to Kaiju from other apps"): picking them up from the worker, reading
// them back, the 24-hour limit, storage that fails, and log out clearing them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearShare, pickUp, readShare, sharePending, shareNotKept } from '../web/src/share-slot.ts';
import { addNote, forgetNotes, readNotes } from '../web/src/held-notes.ts';

const SLOT = 'kaiju-share';
const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-12-20T10:00:00.000Z');

function fakeStorage(failing: string[] = []) {
  const map = new Map<string, string>();
  const run = <T>(call: string, fn: () => T) => { if (failing.includes(call)) throw new Error('blocked'); return fn(); };
  return {
    map,
    getItem: (k: string) => run('get', () => map.get(k) ?? null),
    setItem: (k: string, v: string) => run('set', () => { map.set(k, v); }),
    removeItem: (k: string) => run('remove', () => { map.delete(k); }),
  };
}

/** A service worker container that answers share-ready with `reply` (or never, with null). */
function fakeWorker(reply: unknown | null, o: { controller?: boolean; ready?: Promise<unknown> } = {}) {
  const listeners = new Set<(e: { data: unknown }) => void>();
  const posted: unknown[] = [];
  const worker = {
    ready: o.ready ?? Promise.resolve({}),
    controller: o.controller === false ? null : { postMessage: (m: unknown) => { posted.push(m); if (reply !== null) queueMicrotask(() => listeners.forEach((f) => f({ data: reply }))); } },
    addEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.add(f); },
    removeEventListener: (_: string, f: (e: { data: unknown }) => void) => { listeners.delete(f); },
  };
  return { worker: worker as unknown as NonNullable<Parameters<typeof pickUp>[0]>['worker'], posted, listening: () => listeners.size };
}

/** A timer the test runs by hand. */
function fakeTimer() {
  const pending: { fn: () => void; ms: number; live: boolean }[] = [];
  return {
    later: (fn: () => void, ms: number) => { const t = { fn, ms, live: true }; pending.push(t); return () => { t.live = false; }; },
    fire: () => pending.filter((t) => t.live).forEach((t) => { t.live = false; t.fn(); }),
    waits: () => pending.map((t) => t.ms),
  };
}

const words = { title: 'A page', text: 'Worth a look', url: 'https://example.com/a' };

test('share slot: words from the worker are stored, the address is replaced and nothing else is written', async () => {
  const storage = fakeStorage(); const replaced: string[] = []; const timer = fakeTimer();
  const w = fakeWorker({ type: 'share', ...words });
  assert.equal(await pickUp({ worker: w.worker, storage, now: () => NOW, replace: (a) => replaced.push(a), later: timer.later }), 'kept');
  assert.deepEqual(w.posted, [{ type: 'share-ready' }]);
  assert.deepEqual(JSON.parse(storage.map.get(SLOT)!), { ...words, at: NOW });
  assert.deepEqual([...storage.map.keys()], [SLOT]);
  assert.deepEqual(replaced, ['/idea?from=share-kept']);
  assert.deepEqual(timer.waits(), [5000], 'the page waits five seconds at most');
  assert.equal(w.listening(), 0, 'the listener is removed');
  assert.deepEqual(readShare(storage, () => NOW + 1000), { ...words, at: NOW });
  assert.equal(sharePending(), false);
});

test('share slot: no answer in five seconds stores nothing and leaves the address alone', async () => {
  const storage = fakeStorage(); const replaced: string[] = []; const timer = fakeTimer();
  const w = fakeWorker(null);
  const picking = pickUp({ worker: w.worker, storage, replace: (a) => replaced.push(a), later: timer.later });
  await Promise.resolve();
  assert.equal(sharePending(), true);
  timer.fire();
  assert.equal(await picking, 'lost');
  assert.deepEqual([...storage.map.keys()], []);
  assert.deepEqual(replaced, []);
  assert.equal(w.listening(), 0);
  assert.equal(sharePending(), false);
});

test('share slot: nothing shared, no worker, no controller or a worker that never gets ready store nothing', async () => {
  const cases: [string, Parameters<typeof pickUp>[0]][] = [
    ['the worker said none', { worker: fakeWorker({ type: 'share', none: true }).worker }],
    ['only blanks', { worker: fakeWorker({ type: 'share', title: ' ', text: '', url: '' }).worker }],
    ['no worker in this browser', { worker: undefined }],
    ['no controller', { worker: fakeWorker({ type: 'share', ...words }, { controller: false }).worker }],
    ['the worker failed to start', { worker: fakeWorker({ type: 'share', ...words }, { ready: Promise.reject(new Error('no')) }).worker }],
  ];
  for (const [what, deps] of cases) {
    const storage = fakeStorage(); const timer = fakeTimer();
    assert.equal(await pickUp({ ...deps, storage, later: timer.later, replace: () => assert.fail(`${what}: the address changed`) }), 'lost', what);
    assert.deepEqual([...storage.map.keys()], [], what);
  }
});

test('share slot: a message that is not a share is ignored', async () => {
  const storage = fakeStorage(); const timer = fakeTimer();
  const w = fakeWorker({ type: 'something-else', ...words });
  const picking = pickUp({ worker: w.worker, storage, later: timer.later, replace: () => {} });
  await new Promise((r) => setImmediate(r));
  timer.fire();
  assert.equal(await picking, 'lost');
  assert.deepEqual([...storage.map.keys()], []);
});

test('share slot: a slot is read back, cleared, and ignored and deleted after 24 hours', () => {
  const storage = fakeStorage();
  assert.equal(readShare(storage, () => NOW), null);
  storage.map.set(SLOT, JSON.stringify({ ...words, at: NOW }));
  assert.deepEqual(readShare(storage, () => NOW + 24 * HOUR), { ...words, at: NOW }, 'exactly 24 hours is still fine');
  assert.equal(readShare(storage, () => NOW + 24 * HOUR + 1), null);
  assert.equal(storage.map.has(SLOT), false, 'an old slot is deleted');
  storage.map.set(SLOT, JSON.stringify({ ...words, at: NOW }));
  clearShare(storage);
  assert.equal(storage.map.has(SLOT), false);
  assert.equal(readShare(storage, () => NOW), null);
});

test('share slot: something that is not a slot is ignored and deleted', () => {
  for (const raw of ['not json', '[]', '{"title":1}', JSON.stringify({ ...words, at: 'yesterday' }), 'null']) {
    const storage = fakeStorage();
    storage.map.set(SLOT, raw);
    assert.equal(readShare(storage, () => NOW), null, raw);
    assert.equal(storage.map.has(SLOT), false, raw);
  }
});

test('share slot: storage that throws is caught by every function', async () => {
  const broken = fakeStorage(['get', 'set', 'remove']);
  assert.equal(readShare(broken, () => NOW), null);
  assert.doesNotThrow(() => clearShare(broken));
  const timer = fakeTimer();
  const replaced: string[] = [];
  const result = await pickUp({ worker: fakeWorker({ type: 'share', ...words }).worker, storage: broken, now: () => NOW, replace: (a) => replaced.push(a), later: timer.later });
  assert.equal(result, 'unkept');
  assert.deepEqual(replaced, [], 'the address is not changed when the words were not kept');
  // the words are still on this screen, and the page can say they were not kept
  assert.deepEqual(readShare(broken, () => NOW), { ...words, at: NOW });
  assert.equal(shareNotKept(), true);
  clearShare(broken);
  assert.equal(readShare(broken, () => NOW), null);
  assert.equal(shareNotKept(), false);
});

test('share slot: the address is replaced without a page load', async () => {
  const calls: unknown[][] = [];
  const g = globalThis as unknown as { history?: unknown };
  const before = g.history;
  g.history = { state: { n: 1 }, replaceState: (...a: unknown[]) => { calls.push(a); } };
  try {
    const result = await pickUp({ worker: fakeWorker({ type: 'share', ...words }).worker, storage: fakeStorage(), later: fakeTimer().later });
    assert.equal(result, 'kept');
    assert.deepEqual(calls, [[{ n: 1 }, '', '/idea?from=share-kept']]);
  } finally { g.history = before; }
});

test('share slot: log out (forgetNotes) clears the shared words, with or without kept notes', () => {
  for (const withNote of [false, true]) {
    const storage = fakeStorage(); const session = fakeStorage();
    storage.map.set(SLOT, JSON.stringify({ ...words, at: Date.now() }));
    if (withNote) assert.ok(addNote({ text: 'kept idea', kind: 'feature' }, storage).ok);
    const r = forgetNotes(storage, session);
    assert.equal(r.ok, true);
    assert.equal(storage.map.has(SLOT), false, 'the shared words are gone');
    assert.equal(r.count, withNote ? 1 : 0);
    if (withNote) assert.deepEqual(readNotes(session as never).notes, [], 'removed notes wait in the session, not in the notes list');
  }
});

test('share slot: forgetNotes still works when the slot cannot be deleted', () => {
  const storage = fakeStorage(); const session = fakeStorage();
  assert.ok(addNote({ text: 'kept idea', kind: 'feature' }, storage).ok);
  const stuck = { ...storage, removeItem: (k: string) => { if (k === SLOT) throw new Error('blocked'); storage.removeItem(k); } };
  assert.deepEqual(forgetNotes(stuck, session), { ok: true, count: 1 });
});
