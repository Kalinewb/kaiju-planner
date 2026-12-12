// A link to a record that is not in the list (?item=…) says why: still looking, could not read the list (with Try again),
// or, only after the list was read again without it, that it is gone and may be in the Trash.
// The pure rule (linkedRead, linkedState), the real useLinkedRead hook and the real pages are all run, never a copy of them.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const linkedFile: string = '../web/src/linked-item.ts';
const noticeFile: string = '../web/src/linked-notice.tsx';
const planningFile: string = '../web/src/planning.tsx';
const miscFile: string = '../web/src/pages-misc.tsx';
const issuesFile: string = '../web/src/issues.tsx';
const { linkedRead, linkedState, useLinkedRead } = await import(linkedFile);
const { LinkedNotice } = await import(noticeFile);
const { Kanban } = await import(planningFile);
const { Collection } = await import(miscFile);
const { IssuesPage } = await import(issuesFile);

// A drawer opened by a link asks the page for these.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); } });

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const TRASH = /not here any more\. It may be in the Trash/;
const CONNECTION = /could not be opened, because the list could not be read\. Check your connection and try again/;

// ---- The rule itself ----

test('linkedRead: a read counts only when it came after the link and none is under way; a failure is the list error', () => {
  assert.deepEqual(linkedRead({ reads: 1, busy: false, error: null }, 1), { read: false, failed: false });
  assert.deepEqual(linkedRead({ reads: 2, busy: false, error: null }, 1), { read: true, failed: false });
  assert.deepEqual(linkedRead({ reads: 2, busy: true, error: null }, 1), { read: false, failed: false });
  assert.deepEqual(linkedRead({ reads: 1, busy: false, error: 'No connection' }, 1), { read: false, failed: true });
});

test('linkedState: loading until the list is read again, failed when that read fails, gone only after a read without the record', () => {
  const list = { reads: 1, busy: false, error: null };
  assert.equal(linkedState(null, false, list, 1), 'none', 'no link');
  assert.equal(linkedState('t1', true, { ...list, reads: 2 }, 1), 'none', 'the record is in the list');
  assert.equal(linkedState('t1', false, list, 1), 'loading', 'the list was read before the link');
  assert.equal(linkedState('t1', false, { ...list, reads: 2, busy: true }, 1), 'loading', 'a read is under way');
  assert.equal(linkedState('t1', false, { ...list, error: 'No connection' }, 1), 'failed');
  assert.equal(linkedState('t1', false, { ...list, reads: 2, error: 'No connection' }, 1), 'failed', 'an error is never the Trash');
  assert.equal(linkedState('t1', false, { ...list, reads: 2 }, 1), 'gone');
  assert.equal(linkedState('t1', false, { reads: 1, busy: false, error: null }, 0), 'gone', 'the first read already came after the link');
});

// ---- The real hook, with a list we control ----

/** Draws a screen into just enough of a page, and returns it with a way to look at it. */
async function mount(t: TestContext, screen: ReactElement) {
  const page: any = new FakeNode(9, '#document', null);
  page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
  page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
  Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(screen));
  const find = (ok: (n: FakeNode) => boolean) => box.all().find(ok);
  return { box, text: () => box.textContent, find, button: (text: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(text)), link: (text: string) => find((n) => n.nodeName === 'A' && n.textContent === text) };
}

type Rows = { data: { id: string }[] | null; error: string | null; reads: number; busy: boolean };
let setList: (l: Rows) => void;
let retried = 0;
let said = '';

/** Calls the real useLinkedRead with a list the test changes, and shows what the pages show for its answer. */
function Probe({ first }: { first: Rows }) {
  const [list, set] = useState(first);
  setList = set;
  const state = useLinkedRead(list, (r: { id: string }) => r.id);
  said = state;
  return createElement(LinkedNotice, { state, what: 'task', onRetry: () => { retried++; } });
}

const withLink = (link: string, child: ReactElement) => createElement(MemoryRouter, { initialEntries: [link] }, child);
const rows = (...ids: string[]) => ids.map((id) => ({ id }));

test('useLinkedRead: a list read before the link says loading, then the Trash only once it is read again without the record', async (t) => {
  const screen = await mount(t, withLink('/tasks?item=t9', createElement(Probe, { first: { data: rows('t1', 't2'), error: null, reads: 1, busy: false } })));
  assert.equal(said, 'loading', 'the list was read before the link, so it proves nothing yet');
  assert.match(screen.text(), /Looking for that task…/);
  assert.doesNotMatch(screen.text(), TRASH);

  await act(async () => setList({ data: rows('t1', 't2'), error: null, reads: 1, busy: true }));
  assert.equal(said, 'loading', 'being read again');
  assert.doesNotMatch(screen.text(), TRASH);

  await act(async () => setList({ data: rows('t1', 't2'), error: null, reads: 2, busy: true }));
  assert.equal(said, 'loading', 'a read just finished but another one is under way');

  await act(async () => setList({ data: rows('t1', 't2'), error: null, reads: 2, busy: false }));
  assert.equal(said, 'gone');
  assert.match(screen.text(), TRASH);
  assert.doesNotMatch(screen.text(), /Looking for/);
  assert.ok(screen.link('Trash'), 'the Trash is a link');
});

test('useLinkedRead: a read that fails says so, with Try again, and never the Trash', async (t) => {
  const screen = await mount(t, withLink('/tasks?item=t9', createElement(Probe, { first: { data: rows('t1'), error: null, reads: 1, busy: false } })));
  await act(async () => setList({ data: rows('t1'), error: 'You are offline.', reads: 1, busy: false }));
  assert.equal(said, 'failed');
  assert.match(screen.text(), CONNECTION);
  assert.doesNotMatch(screen.text(), /Trash/);
  assert.doesNotMatch(screen.text(), /You are offline|t9/, 'no raw error or id on screen');
  const retry = screen.button('Try again');
  assert.ok(retry, 'Try again is offered');
  await act(async () => props(retry).onClick());
  assert.equal(retried, 1);

  // Pressing it clears the error and reads again: loading, then the answer.
  await act(async () => setList({ data: rows('t1'), error: null, reads: 1, busy: true }));
  assert.equal(said, 'loading');
  await act(async () => setList({ data: rows('t1'), error: null, reads: 2, busy: false }));
  assert.equal(said, 'gone');
});

test('useLinkedRead: nothing is said when there is no link or the record is in the list', async (t) => {
  const none = await mount(t, withLink('/tasks', createElement(Probe, { first: { data: rows('t1'), error: 'You are offline.', reads: 2, busy: false } })));
  assert.equal(said, 'none');
  assert.equal(none.text(), '');
  const found = await mount(t, withLink('/tasks?item=t1', createElement(Probe, { first: { data: rows('t1'), error: null, reads: 2, busy: false } })));
  assert.equal(said, 'none');
  assert.equal(found.text(), '');
});

// ---- The real pages ----

type Net = 'ok' | 'down' | 'hold';
const net = { mode: 'ok' as Net, held: [] as (() => void)[] };
const record = (id: string, kind: string) => ({ id, kind, title: `The ${kind} ${id}`, status: kind === 'task' ? 'To do' : 'Draft', data: { name: `The ${kind} ${id}` }, prov: {}, flags: {}, approved: null, project_id: 'p', created_at: '2026-01-01', updated_at: '2026-01-01' });
const issueRow = (id: string) => ({ issue: record(id, 'issue'), where: '', comment_count: 0 });

/** What the planner answers: the records of each kind this page asks for. */
function answer(url: string) {
  if (/\/issues(\?|$)/.test(url) && !/kind=/.test(url)) return [issueRow('i1')];
  const kind = /kind=(\w+)/.exec(url)?.[1];
  return kind && ['task', 'decision', 'doc', 'debt', 'issue'].includes(kind) ? [record(`${kind}1`, kind)] : [];
}

let go: (to: string) => void;
function Navigator() { const navigate = useNavigate(); go = (to) => navigate(to); return null; }

async function pageAt(t: TestContext, path: string, page: ReactElement) {
  const realFetch = globalThis.fetch;
  net.mode = 'ok'; net.held = [];
  globalThis.fetch = (async (url: string) => {
    if (net.mode === 'down') throw new TypeError('fetch failed');
    if (net.mode === 'hold') await new Promise<void>((done) => net.held.push(done));
    return new Response(JSON.stringify(answer(String(url))));
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const screen = createElement(MemoryRouter, { initialEntries: [path] },
    createElement(Navigator),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p' } } }) },
      createElement(Route, { path, element: page }))));
  const view = await mount(t, screen);
  await act(async () => new Promise<void>((done) => setTimeout(done, 20)));
  return view;
}
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 20)));

const PAGES: { name: string; path: string; param: string; element: () => ReactElement; what: string }[] = [
  { name: 'Tasks', path: '/tasks', param: 'item', element: () => createElement(Kanban), what: 'task' },
  { name: 'Decisions', path: '/decisions', param: 'item', element: () => createElement(Collection, { kind: 'decision' }), what: 'decision' },
  { name: 'Documentation', path: '/docs', param: 'item', element: () => createElement(Collection, { kind: 'doc' }), what: 'documentation page' },
  { name: 'Technical debt', path: '/debt', param: 'item', element: () => createElement(Collection, { kind: 'debt' }), what: 'technical debt item' },
  { name: 'Issues', path: '/issues', param: 'issue', element: () => createElement(IssuesPage), what: 'issue' },
];

for (const p of PAGES) {
  test(`${p.name}: a link to a missing record says loading, then the Trash only after the list was read without it`, async (t) => {
    const view = await pageAt(t, p.path, p.element());
    assert.doesNotMatch(view.text(), /not here any more|Looking for/, 'no link, no notice');

    net.mode = 'hold';
    await act(async () => go(`${p.path}?${p.param}=missing`));
    assert.match(view.text(), new RegExp(`Looking for that ${p.what}…`), 'the list is being read again');
    assert.doesNotMatch(view.text(), /Trash/);

    net.mode = 'ok';
    await act(async () => { for (const done of net.held.splice(0)) done(); });
    await settle();
    assert.match(view.text(), new RegExp(`That ${p.what} is ${TRASH.source}`));
    assert.doesNotMatch(view.text(), /Looking for|Check your connection/);
    assert.ok(view.link('Trash'));
  });

  test(`${p.name}: a link while the list cannot be read says so with Try again, never the Trash, and Try again finishes it`, async (t) => {
    const view = await pageAt(t, p.path, p.element());
    net.mode = 'down';
    await act(async () => go(`${p.path}?${p.param}=missing`));
    await settle();
    assert.match(view.text(), CONNECTION);
    assert.doesNotMatch(view.text(), TRASH);
    assert.doesNotMatch(view.text(), /fetch failed|missing/, 'no raw error or id');
    const retry = view.button('Try again');
    assert.ok(retry, 'Try again is offered');
    assert.match(String(props(retry).className), /min-h-11/, 'a touch target of 44 px');

    net.mode = 'ok';
    await act(async () => props(retry).onClick());
    await settle();
    assert.match(view.text(), new RegExp(`That ${p.what} is ${TRASH.source}`), 'the read worked and the record is not in it');
    assert.doesNotMatch(view.text(), CONNECTION);
  });

  test(`${p.name}: a link to a record that is in the list shows no notice`, async (t) => {
    const view = await pageAt(t, p.path, p.element());
    const id = p.param === 'issue' ? 'i1' : `${p.what.startsWith('technical') ? 'debt' : p.what.startsWith('documentation') ? 'doc' : p.what}1`;
    await act(async () => go(`${p.path}?${p.param}=${id}`));
    await settle();
    assert.doesNotMatch(view.text(), /not here any more|Looking for|Check your connection/);
  });
}
