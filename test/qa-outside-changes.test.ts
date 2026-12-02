// An open QA checklist must never save its old list of checks over newer ones (checks Claude added, say). With nothing
// unsaved it shows the newer version; with a change waiting the two are joined; a checklist deleted elsewhere keeps what
// was typed and says so in plain words.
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
import { mergeChecks } from '../shared/qa-merge.ts';
import type { Entity } from '../shared/schema.ts';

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
/** What the app listens for on the window and the document, so a test can say "you came back to this tab". */
const listeners = new Map<string, Set<() => void>>();
const events = {
  addEventListener: (name: string, f: () => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(f); },
  removeEventListener: (name: string, f: () => void) => { listeners.get(name)?.delete(f); },
};
const page: any = Object.assign(new Node_(9, '#document', null), { visibilityState: 'visible', ...events });
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, ...events }, IS_REACT_ACT_ENVIRONMENT: true });

const qaFile: string = '../web/src/qa.tsx';
const { QaPage } = await import(qaFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost, dismiss } = await import(toastFile);
const savesFile: string = '../web/src/page-saves.ts';
const { createPageSaves, qaSaves } = await import(savesFile) as typeof import('../web/src/page-saves.ts');

type Check = { id: string; text: string; state: string; note: string };
const check = (id: string, text: string, state = 'todo', note = ''): Check => ({ id, text, state, note });
const CHECKS = [check('a', 'Opens', 'pass'), check('b', 'Saves', 'fail', 'Nothing happened')];

/** Draws the QA page with one checklist, against a real store that "elsewhere" can change behind the screen's back. */
async function show(t: TestContext, { items = CHECKS, second = false }: { items?: Check[]; second?: boolean } = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const shed = make('part', { name: 'Shed' }), gate = make('part', { name: 'Gate' });
  const qa = make('qa', { name: 'Release check', notes: '', part_id: shed.id, items: JSON.stringify(items) });
  if (second) make('qa', { name: 'Other list', items: '[]' });

  const net = { patches: [] as { data: Record<string, string>; if_updated_at?: string }[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    try {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (init.method === 'PATCH') {
        net.patches.push(body);
        return reply(store.update(path.split('/').pop()!, { data: body.data, ifUpdatedAt: body.if_updated_at }));
      }
      if (init.method === 'POST' && path === '/api/entities') return reply(store.create(body), 201);
      assert.ok(!init.method || init.method === 'GET', `${init.method} ${path}`);
      return reply(store.list(Object.fromEntries(new URLSearchParams(query))));
    } catch (e) {
      assert.ok(e instanceof HttpError, String(e));
      return reply({ error: e.message, ...(e.extra as object | undefined) }, e.status);
    }
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }); // toasts, looking again and the autosave wait on timers
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) }))))));
  await settle();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const labelled = (label: string, nth = 0) => { const n = all().filter((x) => x.attributes['aria-label'] === label)[nth]; assert.ok(n, `no box "${label}"`); return n; };
  const view = {
    store, qa, shed, gate, project, net, settle,
    saved: () => store.get(qa.id).data,
    items: () => JSON.parse(store.get(qa.id).data.items) as Check[],
    text: () => box.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    /** What each check on screen says, in order. */
    checks: () => all().filter((n) => n.attributes['aria-label'] === 'Check').map((n) => props(n).value as string),
    /** The result ticked for each check on screen. */
    ticked: () => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-checked'] === 'true').map((n) => n.attributes['aria-label']),
    shown: (label: string) => props(labelled(label)).value as string,
    button,
    async press(name: string) {
      const b = button(name);
      assert.ok(b, `no button "${name}"`);
      await act(async () => { await assert.doesNotReject(async () => { await props(b).onClick({}); }); });
      await settle();
    },
    async tick(check: number, result: string) {
      const b = all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-label'] === result)[check];
      await act(async () => { props(b).onClick({}); });
    },
    /** Types into the box with this label, without letting any time pass. */
    async type(label: string, value: string, nth = 0) {
      await act(async () => { props(labelled(label, nth)).onChange({ target: { value } }); });
    },
    /** Adds the check being typed, with Enter. */
    async enter(label: string) {
      await act(async () => { props(labelled(label)).onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      await settle();
    },
    async choose(id: string, value: string) {
      const s = all().find((n) => n.attributes.id === id);
      await act(async () => { await props(s).onChange({ target: { value } }); });
      await settle();
    },
    /** Elsewhere (Claude Code, another tab) changes the checklist. The screen does not know yet. */
    elsewhere(data: Record<string, string>) { return store.update(qa.id, { data }); },
    addElsewhere(...more: Check[]) { return store.update(qa.id, { data: { items: JSON.stringify([...JSON.parse(store.get(qa.id).data.items), ...more]) } }); },
    /** The screen reads the list again by itself, every few seconds. */
    async look() { await act(async () => { t.mock.timers.tick(10_000); }); await settle(); },
    /** Coming back to the tab. */
    async comeBack() { await act(async () => { listeners.get('focus')?.forEach((f) => f()); }); await settle(); },
  };
  return view;
}
type View = Awaited<ReturnType<typeof show>>;

const NEWER = /was changed somewhere else/;

// The joining of two lists of checks.
const join = (base: Check[], mine: Check[], theirs: Check[]) => JSON.parse(mergeChecks(JSON.stringify(base), JSON.stringify(mine), JSON.stringify(theirs))!) as Check[];

test('joining: a check added elsewhere is kept next to a tick made here', () => {
  const claude = check('c', 'Locks');
  assert.deepEqual(join(CHECKS, [check('a', 'Opens', 'fail'), CHECKS[1]], [...CHECKS, claude]), [check('a', 'Opens', 'fail'), CHECKS[1], claude]);
});

test('joining: a check added elsewhere goes after the check it followed there', () => {
  const claude = check('c', 'Locks');
  assert.deepEqual(join(CHECKS, CHECKS, [CHECKS[0], claude, CHECKS[1]]).map((i) => i.id), ['a', 'c', 'b']);
  assert.deepEqual(join(CHECKS, [CHECKS[1], CHECKS[0]], [claude, ...CHECKS]).map((i) => i.id), ['c', 'b', 'a']);
});

test('joining: different parts of one check are both kept, and the same part is the one changed here', () => {
  const both = join(CHECKS, [check('a', 'Opens', 'fail')], [check('a', 'Opens quickly', 'pass', 'Claude looked'), CHECKS[1]]);
  assert.deepEqual(both.find((i) => i.id === 'a'), check('a', 'Opens quickly', 'fail', 'Claude looked'));
});

test('joining: a check removed here stays removed, unless it was changed elsewhere', () => {
  assert.deepEqual(join(CHECKS, [CHECKS[1]], CHECKS).map((i) => i.id), ['b']);
  assert.deepEqual(join(CHECKS, [CHECKS[1]], [check('a', 'Opens', 'fail'), CHECKS[1]]).map((i) => i.id), ['a', 'b']);
});

test('joining: a check removed elsewhere stays removed, unless it was changed here', () => {
  assert.deepEqual(join(CHECKS, CHECKS, [CHECKS[1]]).map((i) => i.id), ['b']);
  assert.deepEqual(join(CHECKS, [check('a', 'Opens', 'fail'), CHECKS[1]], [CHECKS[1]]).map((i) => i.id), ['a', 'b']);
});

test('joining: a list that cannot be read, or would be too long, is not guessed at', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => check(`k${i}`, `Check ${i}`));
  assert.equal(mergeChecks(JSON.stringify(many(299)), JSON.stringify([...many(299), check('x', 'X')]), JSON.stringify([...many(299), check('y', 'Y')])), undefined);
  assert.equal(mergeChecks('[]', 'not a list', '[]'), undefined);
  // A check cleared on screen, and not yet fixed, is still joined: it is refused later, with its own message.
  assert.equal(join([], [check('a', '')], [check('b', 'B')]).length, 2);
});

// The open checklist.
test('with nothing unsaved, a checklist changed elsewhere shows the newer one by itself, and says so', async (t) => {
  const view = await show(t);
  assert.deepEqual(view.checks(), ['Opens', 'Saves']);
  view.addElsewhere(check('c', 'Locks'));
  view.elsewhere({ name: 'Release check 2', notes: 'Use the test account' });
  await view.look();
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks']);
  assert.equal(view.shown('Checklist name'), 'Release check 2');
  assert.equal(view.shown('Notes'), 'Use the test account');
  assert.match(view.text(), /“Release check 2” was changed somewhere else \(another tab, or Claude Code\)\. You now see the newer version\./);
  assert.equal(view.net.patches.length, 0, 'looking at it saves nothing');
});

test('coming back to the tab also shows the newer checks, and the next tick builds on them', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'));
  await view.comeBack();
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks']);
  await view.tick(2, 'Pass');
  await view.settle();
  assert.deepEqual(view.items().map((i) => [i.id, i.state]), [['a', 'pass'], ['b', 'fail'], ['c', 'pass']]);
});

test('a tick made before the screen has seen new checks does not remove them', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'), check('d', 'Rings'));
  await view.tick(1, 'Pass');
  await view.settle();
  assert.deepEqual(view.items().map((i) => [i.id, i.state]), [['a', 'pass'], ['b', 'pass'], ['c', 'todo'], ['d', 'todo']]);
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks', 'Rings']);
  assert.match(view.text(), /Your changes and the newer ones are now together\./);
  assert.deepEqual(view.alerts(), []);
});

test('a change made while the newer checks are read is joined with them, and then saved', async (t) => {
  const view = await show(t);
  await view.type('Check', 'Opens fast', 0); // waiting to be saved
  view.addElsewhere(check('c', 'Locks'));
  await view.comeBack();
  assert.deepEqual(view.checks(), ['Opens fast', 'Saves', 'Locks']);
  assert.deepEqual(view.items().map((i) => i.text), ['Opens fast', 'Saves', 'Locks']);
  assert.deepEqual(view.alerts(), []);
});

test('a new check added here keeps the ones added elsewhere', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'));
  await view.type('Add a check', 'Rings');
  await view.enter('Add a check');
  assert.deepEqual(view.items().map((i) => i.text), ['Opens', 'Saves', 'Locks', 'Rings']);
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks', 'Rings']);
});

test('a name or notes typed after checks were added elsewhere do not hide them, and the next tick keeps them', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'));
  await view.type('Notes', 'Use the test account');
  await view.settle();
  // The save of the notes was not conditional, as before, and its answer shows the checks that came meanwhile.
  assert.equal(view.net.patches.at(-1)!.if_updated_at, undefined);
  assert.deepEqual(view.net.patches.at(-1)!.data, { notes: 'Use the test account' });
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks']);
  assert.equal(view.shown('Notes'), 'Use the test account');
  await view.tick(0, 'Fail');
  await view.settle();
  assert.deepEqual(view.items().map((i) => [i.id, i.state]), [['a', 'fail'], ['b', 'fail'], ['c', 'todo']]);
  assert.ok(view.net.patches.at(-1)!.if_updated_at, 'a save of the checks says which version it was made on');
});

test('a name and a tick typed together, after checks were added elsewhere, keep those checks', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'));
  await view.type('Checklist name', 'Release check 2');
  await view.tick(1, 'Pass');
  await view.settle();
  assert.equal(view.store.get(view.qa.id).title, 'Release check 2');
  assert.deepEqual(view.items().map((i) => i.id), ['a', 'b', 'c']);
  assert.equal(view.items()[1].state, 'pass');
});

test('“Save this run” does not write over newer checks: it says so, shows them, and works when pressed again', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks'));
  await view.press('Save this run');
  assert.equal(view.saved().runs ?? '', '', 'nothing was saved');
  assert.deepEqual(view.items().map((i) => i.id), ['a', 'b', 'c']);
  assert.deepEqual(view.checks(), ['Opens', 'Saves', 'Locks']);
  assert.match(view.alerts().join('\n') + view.text(), /Could not save this run\. Your checks are still here\. This checklist was changed somewhere else \(another tab, or Claude Code\) first, and it now shows the newer version\. Look it over, then press the button again\./);
  assert.doesNotMatch(view.text(), /Run saved/);
  await view.press('Save this run');
  assert.match(view.text(), /Run saved\./);
  const runs = JSON.parse(view.saved().runs) as { total: number }[];
  assert.deepEqual(runs.map((r) => r.total), [3]);
  assert.deepEqual(view.items().map((i) => i.id), ['a', 'b', 'c']);
});

test('“Save and start a new run” does not reset newer checks it has not shown', async (t) => {
  const view = await show(t);
  view.addElsewhere(check('c', 'Locks', 'pass'));
  await view.press('Save and start a new run');
  await view.press('Save and reset');
  assert.deepEqual(view.items().map((i) => [i.id, i.state]), [['a', 'pass'], ['b', 'fail'], ['c', 'pass']]);
  assert.match(view.text(), /Could not save this run, so the checklist was not reset\. This checklist was changed somewhere else/);
});

test('a checklist that only this screen changed never says it was changed somewhere else', async (t) => {
  const view = await show(t);
  await view.tick(0, 'Fail');
  await view.settle();
  await view.choose('qa-comp', view.gate.id);
  await view.tick(1, 'Pass');
  await view.press('Save this run');
  await view.press('Save and start a new run');
  await view.press('Save and reset');
  await view.tick(0, 'Pass');
  await view.type('Notes', 'Done');
  await view.settle();
  await view.look();
  assert.doesNotMatch(view.text(), NEWER);
  assert.deepEqual(view.alerts(), []);
  assert.deepEqual(view.items().map((i) => i.state), ['pass', 'todo']);
  assert.equal(view.saved().part_id, view.gate.id);
  assert.equal(view.saved().notes, 'Done');
  assert.equal(JSON.parse(view.saved().runs).length, 2);
});

test('only a save of the checks says which version it was made on', async (t) => {
  const view = await show(t);
  await view.type('Notes', 'Setup');
  await view.type('Checklist name', 'Renamed');
  await view.settle();
  await view.tick(0, 'Skip');
  await view.settle();
  assert.deepEqual(view.net.patches.map((p) => Object.keys(p).sort().join()), ['data', 'data,if_updated_at']);
  assert.deepEqual(view.net.patches[0].data, { notes: 'Setup', name: 'Renamed' });
});

test('a change that cannot be joined is held, nothing is written over, and it can be kept as a new checklist', async (t) => {
  // 299 checks, and one more added both here and elsewhere: 301 would be more than a checklist can hold.
  const many = Array.from({ length: 299 }, (_, i) => check(`k${i}`, `Check ${i}`));
  const view = await show(t, { items: many });
  view.addElsewhere(check('y', 'Added elsewhere'));
  await view.type('Add a check', 'Added here');
  await view.enter('Add a check');
  assert.equal(view.items().length, 300, 'the one added elsewhere is not written over');
  assert.equal(view.items().at(-1)!.id, 'y');
  assert.match(view.alerts().join('\n'), /“Release check” was changed somewhere else \(another tab, or Claude Code\), and those changes could not be joined with yours\. Nothing was written over\. Your latest change is not saved: press “Save as a new checklist” to keep your version\./);
  assert.ok(view.checks().includes('Added here'), 'what was typed is still on screen');
  await view.press('Save as a new checklist');
  const copy = view.store.list({ project_id: view.project.id, kind: 'qa' }).find((q) => q.title === 'Release check (my version)');
  assert.ok(copy, 'a new checklist holds the typed version');
  assert.ok((JSON.parse(copy.data.items) as Check[]).some((i) => i.text === 'Added here'));
  assert.deepEqual(view.alerts(), []);
  assert.equal(view.items().length, 300, 'the checklist it came from is as it was elsewhere');
});

// Deleted elsewhere.
const deleteElsewhere = (view: View) => view.store.remove(view.qa.id, true);
const GONE = /“Release check” was deleted somewhere else \(another tab, or Claude Code\)\. What you typed is still here, but it is not saved\. Press “Save as a new checklist” to keep it, or restore the original from the Trash\./;

test('a checklist deleted elsewhere keeps what was typed, says so, and can be saved as a new checklist', async (t) => {
  const view = await show(t);
  await view.type('Notes', 'Use the test account');
  await view.type('Check', 'Opens at once', 0);
  deleteElsewhere(view);
  await view.comeBack();
  assert.match(view.alerts().join('\n'), GONE);
  assert.equal(view.shown('Notes'), 'Use the test account');
  assert.deepEqual(view.checks(), ['Opens at once', 'Saves']);
  assert.match(view.text(), /Deleted somewhere else, not saved/);
  assert.doesNotMatch(view.text(), /Check your connection|Try again/, 'a deleted checklist is not a connection problem');
  assert.equal(qaSaves.mustAsk(), true, 'closing the tab still asks');

  await view.press('Save as a new checklist');
  const copy = view.store.list({ project_id: view.project.id, kind: 'qa' }).find((q) => q.title === 'Release check (my version)');
  assert.ok(copy);
  assert.equal(copy.data.notes, 'Use the test account');
  assert.deepEqual((JSON.parse(copy.data.items) as Check[]).map((i) => i.text), ['Opens at once', 'Saves']);
  assert.equal(copy.data.part_id, view.shed.id);
  assert.match(view.text(), /Saved as a new checklist, “Release check \(my version\)”\./);
  assert.deepEqual(view.alerts(), []);
  assert.equal(qaSaves.mustAsk(), false);
  assert.equal(view.shown('Checklist name'), 'Release check (my version)');
  assert.equal(view.store.list({ project_id: view.project.id, kind: 'qa' }).length, 1, 'the deleted one stays deleted');
});

test('a change saved after the checklist was deleted finds out then, and keeps the text too', async (t) => {
  const view = await show(t);
  deleteElsewhere(view);
  await view.tick(0, 'Fail');
  await view.settle();
  assert.match(view.alerts().join('\n'), GONE);
  assert.deepEqual(view.ticked(), ['Fail', 'Fail']);
});

test('a check being typed is kept when its checklist is deleted elsewhere, and goes into the new checklist', async (t) => {
  const view = await show(t);
  await view.type('Add a check', 'Locks after a minute');
  deleteElsewhere(view);
  await view.look();
  assert.match(view.alerts().join('\n'), GONE);
  assert.equal(view.shown('Add a check'), 'Locks after a minute');
  await view.press('Save as a new checklist');
  const copy = view.store.list({ project_id: view.project.id, kind: 'qa' }).find((q) => q.title === 'Release check (my version)');
  assert.deepEqual((JSON.parse(copy!.data.items) as Check[]).map((i) => i.text), ['Opens', 'Saves', 'Locks after a minute']);
});

test('with nothing typed, a checklist deleted elsewhere just leaves the list', async (t) => {
  const view = await show(t, { second: true });
  assert.match(view.text(), /Release check/);
  deleteElsewhere(view);
  await view.look();
  assert.doesNotMatch(view.text(), /Release check/);
  assert.match(view.text(), /Other list/);
  assert.deepEqual(view.alerts(), []);
});

test('if the new checklist cannot be made, the text stays and the message says what to do', async (t) => {
  const view = await show(t);
  await view.type('Notes', 'Keep me');
  deleteElsewhere(view);
  await view.look();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
  await view.press('Save as a new checklist');
  globalThis.fetch = real;
  assert.match(view.text(), /Could not save a new checklist\. Can't reach your planner right now\. Check your connection, then try again\. What you typed is still here\. Press “Save as a new checklist” to try again\./);
  assert.equal(view.shown('Notes'), 'Keep me');
  await view.press('Save as a new checklist');
  assert.ok(view.store.list({ project_id: view.project.id, kind: 'qa' }).some((q) => q.title === 'Release check (my version)'));
});

// The saving itself, without a screen.
function planner() {
  const entity = (data: Record<string, string>, at: number): Entity =>
    ({ id: 'q', project_id: 'x', kind: 'qa', title: data.name ?? '', status: '', data, flags: {}, prov: {}, approved: null, approved_at: null, updated_at: String(at) }) as unknown as Entity;
  const held = { qa: entity({ name: 'List', notes: '', items: JSON.stringify(CHECKS) }, 1) };
  const sent: { data: Record<string, string>; if_updated_at?: string }[] = [];
  const send = async (_id: string, body: { data: Record<string, string>; if_updated_at?: string }) => {
    sent.push(body);
    if (body.if_updated_at !== undefined && body.if_updated_at !== held.qa.updated_at) throw Object.assign(new Error('changed'), { status: 409, body: { changed: true, entity: held.qa } });
    held.qa = entity({ ...held.qa.data, ...body.data }, Number(held.qa.updated_at) + 1);
    return held.qa;
  };
  const saves = createPageSaves(send, undefined, { guarded: ['items'], merge: (key, base, mine, theirs) => (key === 'items' ? mergeChecks(base, mine, theirs) : undefined), readName: true });
  return { entity, held, sent, saves };
}

test('a refused save of the checks is joined with the newer list and sent again on the newer version', async () => {
  const { entity, held, sent, saves } = planner();
  saves.seen('x', [held.qa]);
  // Elsewhere: a check added. Here: a tick, made on the version before.
  held.qa = entity({ ...held.qa.data, items: JSON.stringify([...CHECKS, check('c', 'Locks')]) }, 2);
  saves.save('q', { data: { items: JSON.stringify([check('a', 'Opens', 'fail'), CHECKS[1]]) } });
  await saves.finish('q');
  assert.deepEqual(sent.map((s) => s.if_updated_at), ['1', '2']);
  assert.deepEqual((JSON.parse(held.qa.data.items) as Check[]).map((i) => [i.id, i.state]), [['a', 'fail'], ['b', 'fail'], ['c', 'todo']]);
  assert.equal(saves.state('q'), 'saved');
  assert.equal(saves.merged('q'), 1);
  assert.equal(saves.reloads('q'), 1, 'the screen is told to show the joined list');
});

test('a list read that is newer is joined with a waiting change at once, and the screen is told', () => {
  const { entity, held, saves } = planner();
  saves.seen('x', [held.qa]);
  saves.save('q', { data: { items: JSON.stringify([check('a', 'Opens', 'fail'), CHECKS[1]]) } }, 500);
  const newer = entity({ ...held.qa.data, items: JSON.stringify([...CHECKS, check('c', 'Locks')]) }, 2);
  saves.seen('x', [newer]);
  assert.deepEqual((JSON.parse(saves.current(newer).data.items) as Check[]).map((i) => [i.id, i.state]), [['a', 'fail'], ['b', 'fail'], ['c', 'todo']]);
  assert.equal(saves.state('q'), 'saving');
  assert.equal(saves.reloads('q'), 1);
  saves.discard('q');
  assert.equal(saves.mustAsk(), false);
});

test('a name or notes changed elsewhere do not stop a save of the checks, and what is typed here wins', async () => {
  const { entity, held, saves } = planner();
  saves.seen('x', [held.qa]);
  held.qa = entity({ ...held.qa.data, name: 'Elsewhere', notes: 'Elsewhere notes' }, 2);
  saves.save('q', { data: { items: JSON.stringify(CHECKS), notes: 'Mine' } });
  await saves.finish('q');
  assert.equal(saves.state('q'), 'saved');
  assert.equal(held.qa.data.notes, 'Mine');
  assert.equal(held.qa.data.name, 'Elsewhere');
});

test('a save of a name or notes that answers with newer checks is not taken as what is on screen', async () => {
  const { entity, held, saves } = planner();
  saves.seen('x', [held.qa]);
  held.qa = entity({ ...held.qa.data, items: JSON.stringify([...CHECKS, check('c', 'Locks')]) }, 2);
  saves.save('q', { data: { notes: 'Mine' } });
  await saves.finish('q');
  assert.equal(saves.reloads('q'), 1, 'the screen is told to read the checks again');
  assert.deepEqual((JSON.parse(saves.current(held.qa).data.items) as Check[]).map((i) => i.id), ['a', 'b', 'c']);
});

test('without a version to build on, a save is sent as before', async () => {
  const { held, sent, saves } = planner();
  saves.save('q', { data: { items: JSON.stringify(CHECKS) } });
  await saves.finish('q');
  assert.equal(sent[0].if_updated_at, undefined);
  assert.equal(held.qa.updated_at, '2');
});

test('a checklist read just now is saved onto, so what Undo or “Report issue” writes cannot cover newer checks', async () => {
  const { entity, held, sent, saves } = planner();
  saves.learn('q', held.qa);
  held.qa = entity({ ...held.qa.data, items: JSON.stringify([...CHECKS, check('c', 'Locks')]) }, 2);
  saves.save('q', { data: { items: JSON.stringify([CHECKS[0]]) } });
  await saves.finish('q');
  assert.deepEqual(sent.map((s) => s.if_updated_at), ['1', '2']);
  assert.deepEqual((JSON.parse(held.qa.data.items) as Check[]).map((i) => i.id), ['a', 'c'], 'the check removed here is gone, the one added elsewhere is not');
});
