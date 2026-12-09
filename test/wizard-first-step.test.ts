// The first question of New project and of both feature wizards asks for a name that cannot be skipped:
// the button says Next, and pressing it with no name shows one plain message and moves the keyboard to the name box.
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { Fragment, act, createElement } from 'react';
import type { ReactElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';
import ts from 'typescript';
import { parseItems } from '../shared/qa.ts';
import { blocksPage, unsaved } from '../web/src/unsaved.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page to type in a form and press its buttons (as in unsaved.test.ts), which also notes event listeners.
type Listener = (e: unknown) => void;
const events = () => {
  const on = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, f: Listener) { if (!on.has(type)) on.set(type, new Set()); on.get(type)!.add(f); },
    removeEventListener(type: string, f: Listener) { on.get(type)?.delete(f); },
    fire(type: string, e: unknown = {}) { for (const f of [...(on.get(type) ?? [])]) f(e); },
  };
};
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
  contains(n: unknown) { return n === this || this.all().includes(n as Node_); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener(_type: string, _f: Listener) {} removeEventListener(_type: string, _f: Listener) {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
const pageEvents = events(), tab = events();
page.addEventListener = pageEvents.addEventListener; page.removeEventListener = pageEvents.removeEventListener;
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, ...tab }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const read = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');

let ids = 0;
const record = (kind: string, data: Record<string, string>, more: Record<string, unknown> = {}): any => ({
  id: `${kind}-${++ids}`, project_id: 'p1', kind, title: data.name ?? '', status: '', data, flags: {}, prov: {}, approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01T00:00:00.000Z', ...more,
});
const project = record('project', { name: 'Planner' }, { id: 'p1', project_id: null });

interface Sent { method: string; url: string; body: any; keepalive?: boolean }
/** A planner that keeps its records in memory, notes every change sent to it, and can be made to refuse. */
function planner(t: TestContext, records: any[] = []) {
  const real = globalThis.fetch;
  let clock = 0;
  const server = {
    records, sent: [] as Sent[], refuse: '',
    /** A change made somewhere else, for example by Claude Code. */
    change(id: string, data: Record<string, string>) {
      const e = records.find((r) => r.id === id);
      Object.assign(e, { data: { ...e.data, ...data }, updated_at: `2026-02-01T00:00:${String(++clock).padStart(2, '0')}.000Z` });
      e.title = e.data.name ?? e.title;
      return structuredClone(e);
    },
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = init.method!, body = init.body ? JSON.parse(String(init.body)) : undefined;
    const at = new URL(url, 'http://planner');
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method !== 'GET') server.sent.push({ method, url: at.pathname, body, keepalive: init.keepalive });
    if (method !== 'GET' && server.refuse) return reply({ error: server.refuse }, 400);
    const one = /^\/api\/entities\/([^/]+)(\/\w+)?$/.exec(at.pathname);
    const found = one && records.find((r) => r.id === one[1]);
    if (at.pathname === '/api/entities' && method === 'GET') return reply(records.filter((r) => !at.searchParams.get('kind') || r.kind === at.searchParams.get('kind')));
    if (at.pathname === '/api/entities') { const e = record(body.kind, body.data, { project_id: body.project_id ?? null, flags: body.flags ?? {} }); records.push(e); return reply(e); }
    if (one && !found) return reply({ error: 'Not found.' }, 404);
    if (one && !one[2]) {
      if (method === 'GET') return reply({ entity: found, revisions: [], referencedBy: [] });
      // Checks are refused as the real planner refuses them (server/store.ts).
      if (found.kind === 'qa' && body.data.items !== undefined) try { parseItems(body.data.items); } catch (x) { return reply({ error: (x as Error).message }, 400); }
      return reply(server.change(found.id, body.data));
    }
    if (one?.[2] === '/status') { found.status = body.status; return reply(server.change(found.id, {})); }
    if (one?.[2] === '/brief') return reply({ markdown: '# Brief', complete: true, questions: [] });
    if (at.pathname === '/api/ai/status') return reply({ enabled: true, hasKey: true, keyHint: '', model: 'm', models: ['m'] });
    if (at.pathname === '/api/ai/chat') return reply({ reply: 'Tell me more.', proposals: [] });
    return reply([]);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return server;
}

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => { await act(async () => unsaved.pending()?.stay()); for (const unmount of mounted.splice(0)) await unmount(); });

const wait = (ms = 20) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
/** Lets a change reach the lists on screen: they are read again a moment after it. */
const reread = () => wait(120);

/**
 * Draws one page at an address and gives ways to use it. `routes` replaces the usual addresses; `guard` puts the app's
 * own LeaveGuard on the page, so its question ("Discard changes") is answered as a person would.
 */
async function draw(element: ReactElement, at = '/p/p1/here', context: object = { project, reload() {} }, { routes, guard = false }: { routes?: RouteObject[]; guard?: boolean } = {}) {
  const { createRoot } = await import('react-dom/client');
  const { LeaveGuard } = await load('leave-guard.tsx');
  const top = guard ? createElement(Fragment, null, createElement(Outlet, { context }), createElement(LeaveGuard)) : createElement(Outlet, { context });
  const router = createMemoryRouter([{ path: '/', element: top, children: routes ?? [{ path: 'p/:pid/features/:fid', element }, { path: 'p/:pid/here', element }, { path: '*', element: null }] }], { initialEntries: [at] });
  if (!guard) router.getBlocker('leave', blocksPage);
  const box = page.createElement('div');
  const root = createRoot(box);
  let on = true;
  const unmount = async () => { if (on) { on = false; await act(async () => root.unmount()); router.dispose(); } };
  mounted.push(unmount);
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await wait();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  const field = (name: string) => find((n) => n.attributes.id === name || n.attributes['aria-label'] === name, name);
  const button = (label: string) => find((n) => n.nodeName === 'BUTTON' && n.textContent === label, label);
  const event = { preventDefault() {}, stopPropagation() {} };
  return {
    router, unmount, field, button,
    text: () => box.textContent as string,
    has: (label: string) => all().some((n) => n.nodeName === 'BUTTON' && n.textContent === label),
    value: (name: string) => props(field(name)).value as string, // what the field shows
    type: (name: string, value: string) => act(async () => props(field(name)).onChange({ target: { value } })),
    press: async (label: string) => { await act(async () => props(button(label)).onClick?.(event)); await wait(); },
    click: async (what: (n: any) => boolean) => { await act(async () => props(find(what, 'thing to click')).onClick(event)); await wait(); },
    submit: async (name?: string) => { await act(async () => props(find((n) => n.nodeName === 'FORM' && (!name || n.contains(field(name))), 'form')).onSubmit(event)); await wait(); },
    answer: async (how: 'stay' | 'leave') => { assert.ok(unsaved.pending(), 'no question was asked'); await act(async () => unsaved.pending()![how]()); await wait(); },
  };
}


const MESSAGE = 'Give it a short name first. You can change it later.';

async function check(t: TestContext, name: string, wizard: () => Promise<ReactElement>, nameBox: string, second: string) {
  const server = planner(t);
  const form = await draw(await wizard());
  assert.equal(form.has('Skip for now'), false);
  assert.equal(form.has('Next'), true);
  let focused = 0;
  form.field(nameBox).focus = () => { focused++; };
  await form.press('Next');
  assert.ok(form.text().includes(MESSAGE), 'the message about the name');
  assert.equal(form.text().includes(second), false, 'still on step 1');
  assert.equal(focused, 1, 'the keyboard moves to the name box');
  assert.deepEqual(server.sent, []);
  await form.type(nameBox, name);
  assert.equal(form.text().includes(MESSAGE), false, 'the message goes once typing starts');
  await form.press('Next');
  assert.ok(form.text().includes(second), 'moved to step 2');
}

test('new project: no Skip for now on the name question; Next without a name explains and sends nothing', async (t) => {
  const { NewProject } = await load('pages-projects.tsx');
  await check(t, 'Garden app', async () => createElement(NewProject), 'q', 'Question 2 of');
});

test('describe a new feature: no Skip for now on the name question; Next without a name explains and sends nothing', async (t) => {
  const { FeatureWizard } = await load('features.tsx');
  await check(t, 'Dark mode', async () => createElement(FeatureWizard), 'name', 'Step 2 of');
});

test('plan a future feature: no Skip for now on the name question; Next without a name explains and sends nothing', async (t) => {
  const { FeatureWizard } = await load('features.tsx');
  await check(t, 'Offline mode', async () => createElement(FeatureWizard, { future: true }), 'name', 'Step 2 of');
});
