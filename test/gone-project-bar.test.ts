// On "This project is not here any more" the top bar and the phone menu show nothing of the project: not its old name
// and not the + (Quick add) button, which has nowhere to add to. A project that is there is unchanged. A project that
// could not be read because the planner was out of reach is not "gone". A project deleted while its page is open with
// typed text on it keeps its page (DeletedElsewhere). The real app screens are drawn: the shell, the project gate and the page.
import { afterEach, beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(FakeNode.prototype, {
  querySelectorAll() { return []; },
  contains(n: unknown) { return n === this || (this as unknown as FakeNode).all().includes(n as FakeNode); },
});

const appFile: string = '../web/src/App.tsx';
const uiFile: string = '../web/src/ui.tsx';
const apiFile: string = '../web/src/api.ts';
const connectionFile: string = '../web/src/connection.ts';
const { Shell, ProjectGate } = await import(appFile);
const { useUnsaved } = await import(uiFile);
const { mutations } = await import(apiFile);
const { connection } = await import(connectionFile);

const QUICK_ADD = 'Quick add an idea, issue or task';
const GONE = 'This project is not here any more. It may be in the Trash.';

class MapStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
const real = { localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') };
beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: new MapStorage(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: new MapStorage(), configurable: true, writable: true });
});
afterEach(() => {
  for (const [name, d] of Object.entries(real)) { if (d) Object.defineProperty(globalThis, name, d); else delete (globalThis as any)[name]; }
  connection.report(true);
});

const project = { id: 'p1', title: 'Garden', kind: 'project', project_id: null, status: 'Planned', approved: null, approved_at: null, prov: {}, data: { name: 'Garden' }, flags: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

/** What the planner holds: the project is there, deleted, or the planner cannot be reached. */
function planner() {
  const state = { project: 'there' as 'there' | 'deleted' | 'unreachable' };
  const reply = (url: string): Response => {
    const path = url.split('?')[0];
    if (path === '/api/entities/p1') {
      if (state.project === 'unreachable') throw new TypeError('Failed to fetch');
      return state.project === 'deleted' ? new Response(JSON.stringify({ error: 'Not found' }), { status: 404 }) : new Response(JSON.stringify({ entity: project, revisions: [], referencedBy: [] }));
    }
    if (state.project === 'unreachable') throw new TypeError('Failed to fetch');
    if (path === '/api/experimental') return new Response(JSON.stringify({ team_page: false, chat: false, four_places: false }));
    if (path === '/api/projects/p1/attention') return new Response(JSON.stringify({ count: 0, issues_open: 0, decide: [], review: [] }));
    return new Response(JSON.stringify(path.endsWith('/links') || path.endsWith('/comments') ? [] : null));
  };
  return { state, reply };
}

/** A form on the project's page that holds typed text, as many pages do. */
function Typed() {
  useUnsaved(true);
  return createElement('input', { 'aria-label': 'Note', defaultValue: 'half a sentence' });
}

/** The app's real shell and project gate, with a small page inside, drawn at the project's address. */
async function show(t: TestContext, server: ReturnType<typeof planner>, inside: unknown = createElement('p', null, 'The dashboard')) {
  const page: any = new FakeNode(9, '#document', null);
  page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
  page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
  page.documentElement = { dataset: {} };
  const realFetch = globalThis.fetch;
  // A wide screen on a device that follows the light look: the three Quick add buttons are all in the page, and CSS hides two.
  Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, scrollTo() {}, dispatchEvent() { return true; } }, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  globalThis.fetch = (async (url: string) => server.reply(url)) as typeof fetch;
  const box: FakeNode = page.createElement('div');
  const root = createRoot(box as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const router = createMemoryRouter([{ element: createElement(Shell), children: [{ path: 'p/:pid', element: createElement(ProjectGate), children: [{ index: true, element: inside as any }] }] }], { initialEntries: ['/p/p1'] });
  const screen = createElement(RouterProvider, { router });
  await act(async () => root.render(screen));
  const settle = screenSettler(box);
  await settle();
  const buttons = () => box.all().filter((n) => n.nodeName === 'BUTTON');
  return {
    settle,
    text: () => box.textContent,
    quickAdds: () => buttons().filter((n) => n.attributes['aria-label'] === QUICK_ADD).length,
    // The planner's change is seen by every open screen, which reads again.
    changed: async () => { await act(async () => { mutations.n++; mutations.subs.forEach((f: () => void) => f()); }); await settle(); },
    inHeader: () => box.all().find((n) => n.nodeName === 'HEADER')?.textContent ?? '',
    inMenu: () => box.all().find((n) => n.nodeName === 'ASIDE')?.textContent ?? '',
    field: () => box.all().find((n) => n.nodeName === 'INPUT') as (FakeNode & { value: string }) | undefined,
    alerts: () => box.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
  };
}

test('deleted project: a project that is there keeps its name and all three Quick add buttons', async (t) => {
  const screen = await show(t, planner());
  assert.match(screen.inHeader(), /Garden/);
  assert.match(screen.inMenu(), /Garden/);
  assert.equal(screen.quickAdds(), 3, 'the phone menu, the phone bar and the desktop bar each have one');
  assert.match(screen.text(), /The dashboard/);
  assert.doesNotMatch(screen.text(), /not here any more/);
});

test('deleted project: its old name and every Quick add button are gone once the page says it is not here any more', async (t) => {
  const server = planner();
  const screen = await show(t, server);
  assert.equal(screen.quickAdds(), 3);
  server.state.project = 'deleted';
  await screen.changed();
  assert.ok(screen.text().includes(GONE), `the page says it: ${screen.text().slice(0, 300)}`);
  assert.equal(screen.quickAdds(), 0, 'no Quick add in the top bar or the phone menu');
  assert.doesNotMatch(screen.inHeader(), /Garden/, 'the top bar does not name the deleted project');
  assert.doesNotMatch(screen.inMenu(), /Garden/, 'the menu does not name it either');
  assert.doesNotMatch(screen.text(), /Garden/);
});

test('deleted project: a project that was never loaded and is not there shows no Quick add either', async (t) => {
  const server = planner();
  server.state.project = 'deleted';
  const screen = await show(t, server);
  assert.ok(screen.text().includes(GONE));
  assert.equal(screen.quickAdds(), 0);
});

test('deleted project: a planner that cannot be reached is not treated as a deleted project', async (t) => {
  const server = planner();
  const screen = await show(t, server);
  server.state.project = 'unreachable';
  await screen.changed();
  assert.doesNotMatch(screen.text(), /not here any more/, 'it is not called deleted');
  assert.equal(screen.quickAdds(), 3, 'the bar is as it was');
  assert.match(screen.inHeader(), /Garden/);
  // Once it can be reached again, the project is back as it was.
  server.state.project = 'there';
  await screen.changed();
  assert.match(screen.text(), /The dashboard/);
  assert.equal(screen.quickAdds(), 3);
});

test('deleted project: one deleted while its page holds typed text keeps the page, the text and Quick add', async (t) => {
  const server = planner();
  const screen = await show(t, server, createElement(Typed));
  server.state.project = 'deleted';
  await screen.changed();
  assert.ok(screen.alerts().some((s) => /deleted somewhere else/.test(s)), `the notice shows: ${screen.alerts().join(' | ')}`);
  assert.equal(screen.field()?.value, 'half a sentence', 'the typed text stays');
  assert.doesNotMatch(screen.text(), /not here any more/);
  assert.equal(screen.quickAdds(), 3);
});
