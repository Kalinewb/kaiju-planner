// Adding what was kept on this device: the send itself (stubbed), "Add all", and the bar and panel on screen.
// Device storage is a Map-backed fake, and the planner is a stand-in fetch.
import { afterEach, beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import { FakeNode } from './fake-page.ts';
import { ApiError } from '../web/src/api.ts';
import { connection } from '../web/src/connection.ts';
import { addAll, addNote, defaultProject, markTried, oncePerNote, readNotes, removeNote, sendNote, watchNotes } from '../web/src/held-notes.ts';
import type { HeldNote, SendDeps, Sent } from '../web/src/held-notes.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const barFile: string = '../web/src/held-notes-bar.tsx';
const miscFile: string = '../web/src/pages-misc.tsx';
// App.tsx, which the bar's Quick add parts import, looks for a screen query as it loads.
Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const { HeldNotesBar } = await import(barFile);
const { OfflineNotesSwitch } = await import(miscFile);
// The side panel asks whether the keyboard is already inside it, which the stand-in page cannot say by itself.
(FakeNode.prototype as any).contains = function (this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); };

class MapStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
beforeEach(() => { Object.defineProperty(globalThis, 'localStorage', { value: new MapStorage(), configurable: true, writable: true }); });
afterEach(() => {
  if (real) Object.defineProperty(globalThis, 'localStorage', real); else delete (globalThis as any).localStorage;
  connection.report(true);
});

const note = (more: Partial<HeldNote> = {}): HeldNote => ({ id: 'n1', text: ' Rain sensor ', kind: 'feature', at: '2026-12-11T08:00:00.000Z', ...more });
const PART = { id: 'c1', kind: 'part', title: 'Watering', created_at: '2026-01-01T00:00:00.000Z' };
const record = (created_at: string) => ({ id: 'e1', kind: 'feature', title: 'Rain sensor', created_at });
const HOUR_AGO = () => new Date(Date.now() - 3_600_000).toISOString();

function stub(more: { records?: ReturnType<typeof record>[]; parts?: (typeof PART)[]; fail?: Error } = {}) {
  const calls: unknown[][] = [];
  const deps: SendDeps = {
    projectTitle: 'Garden',
    markTried: (id) => { calls.push(['markTried', id]); },
    list: async (p, kind) => { calls.push(['list', p, kind]); return kind === 'part' ? more.parts ?? [PART] : more.records ?? []; },
    create: async (...a) => { calls.push(['create', ...a]); if (more.fail) throw more.fail; },
    remove: (id) => { calls.push(['remove', id]); return { ok: true }; },
  };
  return { deps, calls, did: (what: string) => calls.filter((c) => c[0] === what) };
}

test('send: the note is marked tried, created, and only then removed', async () => {
  const s = stub();
  assert.deepEqual(await sendNote(note(), 'p1', 'task', s.deps), { ok: true, message: 'Added to Garden.' });
  assert.deepEqual(s.calls, [['markTried', 'n1'], ['create', 'p1', 'task', ' Rain sensor ', ''], ['remove', 'n1']]);
});

for (const [what, error] of [['no answer', new ApiError(0, { error: 'No connection.' })], ['a refusal', new ApiError(400, { error: 'Give it a name.' })]] as const) {
  test(`send: after ${what}, the note is kept and the message says what happened`, async () => {
    const s = stub({ fail: error });
    assert.deepEqual(await sendNote(note(), 'p1', 'feature', s.deps), { ok: false, message: `Not added. ${error.message} It is still kept on this device.` });
    assert.equal(s.did('remove').length, 0);
  });
}

test('send: a note never tried is created even when the same title was added an hour ago, without looking', async () => {
  const s = stub({ records: [record(HOUR_AGO())] });
  assert.equal((await sendNote(note(), 'p1', 'feature', s.deps)).ok, true);
  assert.equal(s.did('list').length, 0);
  assert.equal(s.did('create').length, 1);
});

test('send: a tried note whose record is there is removed, not added twice', async () => {
  const tried = new Date().toISOString();
  const s = stub({ records: [record(tried)] });
  assert.deepEqual(await sendNote(note({ tried }), 'p1', 'feature', s.deps), { ok: true, message: 'Already in Garden, so it was not added twice.' });
  assert.deepEqual([s.did('create').length, s.did('remove').length], [0, 1]);
});

test('send: a check that cannot be made leaves the time of the last try alone', async () => {
  const s = stub();
  s.deps.list = async () => { throw new ApiError(0, { error: 'No connection.' }); };
  assert.equal((await sendNote(note({ tried: HOUR_AGO() }), 'p1', 'feature', s.deps)).ok, false);
  assert.deepEqual(s.calls, [], 'a later check still finds what the earlier try added');
});

const inPart = () => note({ project_id: 'p1', part_id: 'c1' });

test('send: in the same project the component is kept while it is there', async () => {
  const s = stub();
  assert.equal((await sendNote(inPart(), 'p1', 'feature', s.deps)).message, 'Added to Garden.');
  assert.equal(s.did('create')[0][4], 'c1');
});

test('send: a component that is gone sends the note to the whole project and says so', async () => {
  const s = stub({ parts: [] });
  assert.match((await sendNote(inPart(), 'p1', 'feature', s.deps)).message, /The component it was for is gone, so it was added to the whole project\./);
  assert.equal(s.did('create')[0][4], '');
});

test('send: another project drops the component without looking for it, and says so', async () => {
  const s = stub();
  assert.match((await sendNote(inPart(), 'p2', 'feature', s.deps)).message, /not in this project, so it was added to the whole project\./);
  assert.equal(s.did('create')[0][4], '');
  assert.equal(s.did('list').length, 0);
});

test('add all: one at a time, stopping at the first that fails, and the rest stay in order', async () => {
  for (const text of ['one', 'two', 'three']) addNote({ text, kind: 'feature' });
  const created: string[] = []; let running = 0;
  const send = async (id: string): Promise<Sent> => {
    assert.equal(running++, 0, 'one at a time');
    const s = stub();
    s.deps.markTried = markTried;
    s.deps.remove = removeNote;
    s.deps.create = async (_p, _k, title) => { if (title === 'two') throw new ApiError(0, { error: 'No connection.' }); created.push(title); };
    const r = await sendNote(readNotes().notes.find((n) => n.id === id)!, 'p1', 'feature', s.deps);
    running--; return r;
  };
  const r = await addAll(readNotes().notes.map((n) => n.id), send);
  assert.deepEqual([r.added, r.total, created], [1, 3, ['one']]);
  assert.deepEqual(readNotes().notes.map((n) => [n.text, !!n.tried]), [['two', true], ['three', false]]);
});

test('add all: a note that is gone by its turn is not counted', async () => {
  const r = await addAll(['a', 'b'], async (id) => (id === 'a' ? null : { ok: true, message: 'x' }));
  assert.deepEqual([r.added, r.total], [1, 1]);
});

test('a second send of a note that is being sent is ignored', async () => {
  const once = oncePerNote(); let runs = 0; let finish!: () => void;
  const job = () => { runs++; return new Promise<string>((done) => { finish = () => done('sent'); }); };
  const first = once('n1', job);
  assert.equal(await once('n1', job), null);
  finish();
  assert.equal(await first, 'sent');
  const again = once('n1', job); finish();
  assert.equal(await again, 'sent', 'free again afterwards');
  assert.equal(runs, 2);
});

test('default project: its own while it exists, otherwise the only one, otherwise none', () => {
  const two = [{ id: 'p1' }, { id: 'p2' }];
  assert.equal(defaultProject({ project_id: 'p2' }, two), 'p2');
  assert.equal(defaultProject({ project_id: 'gone' }, two), '');
  assert.equal(defaultProject({}, two), '');
  assert.equal(defaultProject({ project_id: 'gone' }, [{ id: 'p1' }]), 'p1');
  assert.equal(defaultProject({}, []), '');
});

test('changes made in this tab and in other tabs are heard', (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let storage: ((e: { key: string | null }) => void) | undefined;
  Object.defineProperty(globalThis, 'window', { value: { addEventListener: (_: string, f: typeof storage) => { storage = f; }, removeEventListener: () => { storage = undefined; } }, configurable: true, writable: true });
  t.after(() => { if (had) Object.defineProperty(globalThis, 'window', had); else delete (globalThis as any).window; });
  let heard = 0;
  const stop = watchNotes(() => heard++);
  addNote({ text: 'here', kind: 'task' });
  storage!({ key: 'kaiju-held-notes' }); storage!({ key: null }); storage!({ key: 'kaiju-theme' });
  assert.equal(heard, 3);
  stop();
  addNote({ text: 'later', kind: 'task' });
  assert.equal(heard, 3);
  assert.equal(storage, undefined);
});

// ---------------------------------------------------------------- the bar and panel on screen

const props = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const settle = () => act(async () => { await new Promise<void>((done) => setTimeout(done, 100)); });
const keep = (text: string) => { const r = addNote({ text, kind: 'feature' }); assert.ok(r.ok); };
const project = (id: string, title: string) => ({ project: { id, kind: 'project', title }, summary: {} });

async function bar(t: TestContext, projects: ReturnType<typeof project>[], refuse: (name: string) => boolean = () => false) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(HeldNotesBar)), () => projects);
  const posted: any[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (init.method !== 'POST') return new Response(JSON.stringify(url.includes('/overview') ? projects : []));
    const body = JSON.parse(String(init.body));
    if (refuse(body.data.name)) return new Response(JSON.stringify({ error: 'The planner said no.' }), { status: 400 });
    posted.push(body);
    return new Response(JSON.stringify({ id: 'new', title: body.data.name }), { status: 201 });
  }) as typeof fetch;
  const all = (name: string) => box.all().filter((n) => n.nodeName === name);
  const button = (text: string) => all('BUTTON').find((n) => n.textContent === text);
  return {
    box, posted, button, all,
    async press(text: string) {
      const b = button(text);
      assert.ok(b, `no "${text}" button in: ${box.textContent}`);
      assert.ok(!props(b).disabled, `"${text}" is switched off`);
      await act(async () => { props(b).onClick(); });
      await settle();
    },
    async choose(index: number, id: string) { await act(async () => { props(all('SELECT')[index]).onChange({ target: { value: id } }); }); },
  };
}

test('bar: nothing without notes; with notes it counts them and offers a finger-sized button', async (t) => {
  const empty = await bar(t, []);
  assert.equal(empty.box.textContent, '');
  await act(async () => keep('one'));
  assert.match(empty.box.textContent, /1 idea you wrote on this device is waiting to be added\./);
  await act(async () => keep('two'));
  assert.match(empty.box.textContent, /2 ideas you wrote on this device are waiting to be added\./);
  assert.match(props(empty.button('Add them')!).className, /\bmin-h-11\b/);
  await act(async () => connection.report(false));
  assert.equal(empty.box.textContent, '', 'not while the planner cannot be reached');
});

test('panel: Add waits for a project, then sends the note and removes it', async (t) => {
  keep('Rain sensor');
  const p = await bar(t, [project('p1', 'Garden'), project('p2', 'Shop')]);
  await p.press('Add it');
  assert.match(p.box.textContent, /Rain sensor/);
  assert.equal(props(p.button('Add')!).disabled, true);
  await p.choose(0, 'p2');
  await p.press('Add');
  assert.deepEqual(p.posted, [{ kind: 'feature', project_id: 'p2', data: { name: 'Rain sensor', part_id: '' } }]);
  assert.equal(readNotes().notes.length, 0);
  assert.match(p.box.textContent, /Added to Shop\./);
});

test('panel: Add all stops at the first failure, says how many were added and keeps the rest', async (t) => {
  for (const text of ['one', 'two', 'three']) keep(text);
  const p = await bar(t, [project('p1', 'Garden')], (name) => name === 'two');
  await p.press('Add them');
  await p.press('Add all');
  assert.match(p.box.textContent, /Added 1 of 3\. The rest are still kept on this device\./);
  assert.match(p.box.textContent, /Not added\. The planner said no\. It is still kept on this device\./);
  assert.deepEqual(readNotes().notes.map((n) => n.text), ['two', 'three']);
});

test('panel: Remove can be undone', async (t) => {
  keep('one'); keep('two');
  const p = await bar(t, [project('p1', 'Garden')]);
  await p.press('Add them');
  await p.press('Remove');
  assert.deepEqual(readNotes().notes.map((n) => n.text), ['two']);
  await p.press('Undo');
  assert.deepEqual(readNotes().notes.map((n) => n.text), ['one', 'two']);
});

test('panel: with no projects it links to New project and Add stays off', async (t) => {
  keep('one');
  const p = await bar(t, []);
  await p.press('Add it');
  assert.ok(p.all('A').some((a) => a.attributes.href === '/projects/new'));
  assert.equal(props(p.button('Add')!).disabled, true);
});

test('settings: the switch says what it does, is finger-sized and is on the page', () => {
  const html = renderToStaticMarkup(createElement(OfflineNotesSwitch, { on: false, busy: false, onChange() {} }));
  assert.match(html, /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html, /Write ideas without a connection\..*install it as an app from an https address\./);
  assert.match(readFileSync(new URL(miscFile, import.meta.url), 'utf8'), /<OfflineNotesSwitch on=\{st\.data\.offline_notes\}/);
});

// Details: a note that has them is not removed until the planner's record has them too.
const withDetails = () => note({ details: 'Spice rack\n\nhttps://example.com/rack' });
const FIELD = { feature: 'description', task: 'description', issue: 'problem' } as const;

for (const kind of ['feature', 'task', 'issue'] as const) {
  test(`send: the details of ${kind === 'feature' ? 'an idea' : `a${kind === 'issue' ? 'n' : ''} ${kind}`} go to ${FIELD[kind]}, and are checked before the device copy is removed`, async () => {
    const s = stub();
    s.deps.create = async (...a) => { s.calls.push(['create', ...a]); return { data: { name: a[2], [FIELD[kind]]: a[4] } }; };
    assert.deepEqual(await sendNote(withDetails(), 'p1', kind, s.deps), { ok: true, message: 'Added to Garden.' });
    assert.deepEqual(s.calls, [['markTried', 'n1'], ['create', 'p1', kind, ' Rain sensor ', '', 'Spice rack\n\nhttps://example.com/rack'], ['remove', 'n1']]);
  });
}

for (const [what, saved] of [['nothing', undefined], ['a record without the field', { data: { name: 'Rain sensor' } }], ['a different text', { data: { description: 'Other' } }]] as const) {
  test(`send: a create that gives back ${what} keeps the note, and says the details did not arrive`, async () => {
    const s = stub();
    s.deps.create = async (...a) => { s.calls.push(['create', ...a]); return saved; };
    assert.deepEqual(await sendNote(withDetails(), 'p1', 'feature', s.deps), { ok: false, message: 'Not added fully: the details did not reach your planner. It is still kept on this device.' });
    assert.equal(s.did('remove').length, 0);
  });
}

test('send: a note with no details is created with four arguments and removed even when create gives nothing back', async () => {
  const s = stub();
  assert.equal((await sendNote(note(), 'p1', 'feature', s.deps)).ok, true);
  assert.equal(s.did('create')[0].length, 5, "'create' and its four arguments");
  assert.equal(s.did('remove').length, 1);
});

test('send: a try whose record lost the details does not let the next press remove the note', async () => {
  // First press: the planner saves the name but drops the details.
  const s = stub();
  s.deps.create = async (...a) => { s.calls.push(['create', ...a]); return { data: { name: a[2] } }; };
  const first = await sendNote(withDetails(), 'p1', 'feature', s.deps);
  assert.equal(first.ok, false);
  // Second press: the record from the first try is there, without the details.
  const again = stub({ records: [{ ...record(HOUR_AGO()), data: { name: 'Rain sensor' } } as ReturnType<typeof record>] });
  const r = await sendNote({ ...withDetails(), tried: HOUR_AGO() }, 'p1', 'feature', again.deps);
  assert.deepEqual(r, { ok: false, message: 'Already in Garden, but the details did not reach your planner. They are still kept on this device.' });
  assert.equal(again.did('remove').length, 0, 'the only copy of the details stays');
  assert.equal(again.did('create').length, 0, 'not added twice');
});

test('send: a try whose record has the details is already added, and the note goes', async () => {
  const s = stub({ records: [{ ...record(HOUR_AGO()), data: { name: 'Rain sensor', description: 'Spice rack\n\nhttps://example.com/rack' } } as ReturnType<typeof record>] });
  assert.deepEqual(await sendNote({ ...withDetails(), tried: HOUR_AGO() }, 'p1', 'feature', s.deps), { ok: true, message: 'Already in Garden, so it was not added twice.' });
  assert.equal(s.did('remove').length, 1);
});

test('send: details of only spaces or line breaks are no details, so nothing is said to be missing', async () => {
  const s = stub();
  assert.deepEqual(await sendNote(note({ details: '\n  \n' }), 'p1', 'feature', s.deps), { ok: true, message: 'Added to Garden.' });
  assert.deepEqual(s.did('create'), [['create', 'p1', 'feature', ' Rain sensor ', '']]);
  assert.equal(s.did('remove').length, 1);
});
