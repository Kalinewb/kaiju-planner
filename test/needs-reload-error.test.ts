// When Needs you cannot read the list again, or cannot read the component names, it says so with Try again and never shows an id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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

// Just enough of a page for React to draw the screen and for its buttons to be pressed.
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
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou, LIST_STALE, NAMES_MISSING } = await import(needsFile);
const { readAgain } = await import('../web/src/api.ts');

type Answer = 'works' | 'offline' | 'broken';

/**
 * Draws "Needs you" with one draft feature that belongs to the component "Watering". `server.list` and `server.names` say
 * how the requests for the attention list and for the components are answered. `up` is how they are answered at the start.
 */
async function screen(t: { after(f: () => unknown): void }, up: { list?: Answer; names?: Answer } = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Watering' } });
  store.approve(part.id);
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Dark mode', description: 'Easy on the eyes', part_id: part.id } });
  const server = { list: up.list ?? 'works' as Answer, names: up.names ?? 'works' as Answer, listAsked: 0, namesAsked: 0 };
  const realFetch = globalThis.fetch;
  const answer = (how: Answer, body: unknown) => {
    if (how === 'offline') throw new TypeError('fetch failed');
    if (how === 'broken') return new Response('{"error":"Something went wrong."}', { status: 500 });
    return new Response(JSON.stringify(body));
  };
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) { server.listAsked++; return answer(server.list, store.attention(project.id)); }
    if (path === '/api/entities' && url.includes('kind=part')) { server.namesAsked++; return answer(server.names, store.list({ project_id: project.id, kind: 'part' })); }
    if (path === `/api/entities/${feature.id}`) return new Response(JSON.stringify({ entity: store.get(feature.id), revisions: [], referencedBy: [] }));
    return new Response('[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = (ms = 0) => act(async () => new Promise((done) => setTimeout(done, ms)));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const press = async (button: any) => {
    assert.ok(button, 'the button is not on screen');
    const props = button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => { props.onClick(); });
    await settle();
  };
  const buttons = (): any[] => box.all().filter((n: any) => n.nodeName === 'BUTTON');
  /** The warnings on the page, each with its Try again button. */
  const alerts = (): any[] => box.all().filter((n: any) => n.attributes.role === 'alert');
  const notice = (message: string) => alerts().find((n) => n.textContent.includes(message));
  return {
    server, press, settle, partId: part.id, featureId: feature.id,
    text: () => box.textContent as string,
    notice,
    retryIn: (message: string) => notice(message)?.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Try again'),
    /** What the Component filter offers. */
    componentOptions: () => box.all().find((n: any) => n.attributes['aria-label'] === 'Component').options.map((o: any) => o.textContent as string),
    /** Presses the draft's name, which opens and closes it. */
    toggle: () => press(buttons().find((b) => b.textContent.startsWith('Dark mode'))),
    /** Asks for the list again, as a change elsewhere does, and waits for the answer. */
    reload: async () => { readAgain(); await settle(150); },
  };
}

test('needs reload error: when everything loads, no warning is shown', async (t) => {
  const s = await screen(t);
  assert.equal(s.notice(LIST_STALE), undefined);
  assert.equal(s.notice(NAMES_MISSING), undefined);
  assert.ok(s.componentOptions().includes('Watering'));
});

for (const how of ['offline', 'broken'] as const) {
  test(`needs reload error: a failed reload of the list (${how}) says the list may be out of date and keeps the old rows`, async (t) => {
    const s = await screen(t);
    s.server.list = how;
    await s.reload();
    assert.ok(s.notice(LIST_STALE), s.text());
    assert.ok(s.text().includes('Dark mode'), 'the old rows are gone');
    assert.ok(!s.text().includes('Something went wrong.'));
    assert.match(s.retryIn(LIST_STALE).attributes.class, /\bmin-h-11\b/);
    assert.equal(s.notice(NAMES_MISSING), undefined);
  });
}

test('needs reload error: Try again for the list reads it again and the warning goes away', async (t) => {
  const s = await screen(t);
  s.server.list = 'offline';
  await s.reload();
  const asked = s.server.listAsked;
  await s.press(s.retryIn(LIST_STALE));
  assert.equal(s.server.listAsked, asked + 1);
  assert.ok(s.notice(LIST_STALE), 'it failed again, so it says so again');
  s.server.list = 'works';
  await s.press(s.retryIn(LIST_STALE));
  assert.equal(s.notice(LIST_STALE), undefined);
  assert.ok(s.text().includes('Dark mode'));
});

for (const how of ['offline', 'broken'] as const) {
  test(`needs reload error: component names that never loaded (${how}) are said, the filter is empty and the details show no id`, async (t) => {
    const s = await screen(t, { names: how });
    assert.ok(s.notice(NAMES_MISSING), s.text());
    assert.match(s.retryIn(NAMES_MISSING).attributes.class, /\bmin-h-11\b/);
    assert.equal(s.notice(LIST_STALE), undefined);
    assert.deepEqual(s.componentOptions(), ['Everywhere']);
    await s.toggle();
    assert.ok(s.text().includes('a component (still loading)'), s.text());
    assert.ok(!s.text().includes(s.partId), 'a component id is on screen');
    assert.ok(!s.text().includes('Watering'));
    assert.ok(!s.text().includes('Something went wrong.'));
  });
}

test('needs reload error: Try again for the names brings the names, the filter and the details back', async (t) => {
  const s = await screen(t, { names: 'offline' });
  await s.toggle();
  const asked = s.server.namesAsked;
  await s.press(s.retryIn(NAMES_MISSING));
  assert.equal(s.server.namesAsked, asked + 1);
  assert.ok(s.notice(NAMES_MISSING), 'it failed again, so it says so again');
  s.server.names = 'works';
  await s.press(s.retryIn(NAMES_MISSING));
  assert.equal(s.notice(NAMES_MISSING), undefined);
  assert.deepEqual(s.componentOptions(), ['Everywhere', 'Watering']);
  assert.ok(s.text().includes('Watering'));
  assert.ok(!s.text().includes('a component (still loading)'));
  assert.ok(!s.text().includes(s.partId));
});

test('needs reload error: names that fail on a later reload are said too, and an id is still never shown', async (t) => {
  const s = await screen(t);
  await s.toggle();
  assert.ok(s.text().includes('Watering'));
  s.server.names = 'offline';
  await s.reload();
  assert.ok(s.notice(NAMES_MISSING), s.text());
  assert.ok(!s.text().includes(s.partId));
  assert.ok(!s.text().includes('removed'), 'a component that may only be unread is called removed');
});

test('needs reload error: both failing shows both warnings, each with its own Try again', async (t) => {
  const s = await screen(t, { names: 'offline' });
  s.server.list = 'offline';
  await s.reload();
  assert.ok(s.retryIn(LIST_STALE));
  assert.ok(s.retryIn(NAMES_MISSING));
  assert.notEqual(s.retryIn(LIST_STALE), s.retryIn(NAMES_MISSING));
});

test('needs reload error: the two messages are plain words, name what to do and have no id or error text', () => {
  for (const m of [LIST_STALE, NAMES_MISSING]) {
    assert.match(m, /Check your connection, then try again\.$/);
    assert.doesNotMatch(m, /\b(id|api|error|500|undefined|exception)\b/i);
  }
});
