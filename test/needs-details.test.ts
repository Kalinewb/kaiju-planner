// Opening a draft on "Needs you" must never leave "Loading…" on screen for good when its details cannot be read.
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
const { NeedsYou } = await import(needsFile);

const FAILED = 'Could not load the details. Check your connection, then try again.';
type Answer = 'works' | 'offline' | 'broken' | 'gone' | 'waits';

/** Draws "Needs you" with one draft feature. `server.details` says how the request for its details is answered. */
async function screen(t: { after(f: () => unknown): void }) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Dark mode', description: 'Easy on the eyes at night' } });
  const server = { details: 'works' as Answer, asked: 0, answer: () => {} };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path !== `/api/entities/${feature.id}`) return new Response('[]');
    server.asked++;
    if (server.details === 'offline') throw new TypeError('fetch failed');
    if (server.details === 'broken') return new Response('{"error":"Something went wrong."}', { status: 500 });
    if (server.details === 'gone') return new Response('{"error":"Not found"}', { status: 404 });
    if (server.details === 'waits') await new Promise<void>((done) => { server.answer = done; });
    return new Response(JSON.stringify({ entity: store.get(feature.id), revisions: [], referencedBy: [] }));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 0)));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const buttons = (): any[] => box.all().filter((n: any) => n.nodeName === 'BUTTON');
  const press = async (button: any) => {
    assert.ok(button, 'the button is not on screen');
    const props = button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => { props.onClick(); });
    await settle();
  };
  const retry = () => buttons().find((b) => b.textContent === 'Try again');
  return {
    server, retry, press, settle,
    text: () => box.textContent as string,
    noButton: () => buttons().find((b) => b.textContent === '✕ No'),
    byId: (id: string) => box.all().find((n: any) => n.attributes.id === id),
    /** Presses the draft's name, which opens and closes it. */
    toggle: () => press(buttons().find((b) => b.textContent.startsWith('Dark mode'))),
  };
}

for (const how of ['offline', 'broken'] as const) {
  test(`needs details: when the request fails (${how}) a plain message and Try again replace Loading…`, async (t) => {
    const s = await screen(t);
    s.server.details = how;
    await s.toggle();
    assert.ok(s.text().includes(FAILED), s.text());
    assert.ok(!s.text().includes('Loading…'));
    assert.ok(!s.text().includes('Something went wrong.'));
    assert.match(s.retry().attributes.class, /\bmin-h-11\b/);
  });
}

test('needs details: Try again after the server recovers shows the fields of the draft', async (t) => {
  const s = await screen(t);
  s.server.details = 'offline';
  await s.toggle();
  s.server.details = 'waits';
  await s.press(s.retry());
  // While the new request runs, it says so instead of keeping the old message.
  assert.ok(s.text().includes('Loading…'));
  assert.equal(s.retry(), undefined);
  s.server.answer();
  await s.settle();
  assert.match(s.text(), /Easy on the eyes at night/);
  assert.ok(!s.text().includes(FAILED));
  assert.ok(!s.text().includes('Loading…'));
  assert.equal(s.retry(), undefined);
  assert.equal(s.server.asked, 2);
});

test('needs details: a failed Try again shows the message and the button again', async (t) => {
  const s = await screen(t);
  s.server.details = 'offline';
  await s.toggle();
  await s.press(s.retry());
  assert.equal(s.server.asked, 2);
  assert.ok(s.text().includes(FAILED));
  assert.ok(s.retry());
});

test('needs details: closing a failed draft asks nothing, and opening it again tries once more', async (t) => {
  const s = await screen(t);
  s.server.details = 'offline';
  await s.toggle();
  await s.toggle();
  assert.equal(s.server.asked, 1);
  assert.ok(!s.text().includes(FAILED));
  s.server.details = 'works';
  await s.toggle();
  assert.equal(s.server.asked, 2);
  assert.match(s.text(), /Easy on the eyes at night/);
});

test('needs details: a draft that was deleted elsewhere says where it may be', async (t) => {
  const s = await screen(t);
  s.server.details = 'gone';
  await s.toggle();
  assert.match(s.text(), /This item is not here any more\. It may be in the Trash\./);
  assert.ok(!s.text().includes('Loading…'));
});

test('needs details: when it works, Loading… gives way to the fields', async (t) => {
  const s = await screen(t);
  s.server.details = 'waits';
  await s.toggle();
  assert.ok(s.text().includes('Loading…'));
  s.server.answer();
  await s.settle();
  assert.match(s.text(), /Easy on the eyes at night/);
  assert.ok(!s.text().includes('Loading…'));
  assert.equal(s.retry(), undefined);
  await s.toggle();
  assert.doesNotMatch(s.text(), /Easy on the eyes at night/);
  await s.toggle();
  assert.match(s.text(), /Easy on the eyes at night/);
  assert.equal(s.server.asked, 2);
});

// ---- Names, never raw ids, in the details of a draft; and what "✕ No" does, said on the page ----
const { detailValue } = await import('../shared/needsPage.ts');
const PART = 'part-7f3a9c';
const GONE = 'part-deadbeef-trashed';
const known = (id: string) => (id === PART ? 'Garden › Watering' : '');

test('needs details: loaded and known gives the path of the component', () => {
  assert.equal(detailValue('part_id', PART, known, true), 'Garden › Watering');
  assert.equal(detailValue('parent_id', PART, known, true), 'Garden › Watering');
});

test('needs details: loaded and unknown says the component was removed, never the id', () => {
  for (const key of ['part_id', 'parent_id']) {
    const out = detailValue(key, GONE, known, true);
    assert.equal(out, 'a component that was removed (see the Trash)');
    assert.ok(!out.includes(GONE));
  }
});

test('needs details: not loaded or failed gives a neutral phrase, never the id or "removed"', () => {
  for (const key of ['part_id', 'parent_id']) {
    for (const id of [GONE, PART]) {
      const out = detailValue(key, id, () => '', false);
      assert.equal(out, 'a component (still loading)');
      assert.ok(!out.includes(id));
      assert.doesNotMatch(out, /removed/i);
    }
  }
  // A path that is known is still shown, whatever the loading state says.
  assert.equal(detailValue('part_id', PART, known, false), 'Garden › Watering');
});

test('needs details: links to other records never show an id', () => {
  for (const key of ['feature_id', 'phase_id', 'source_id', 'anything_id']) {
    for (const loaded of [true, false]) {
      const out = detailValue(key, 'feat-123456', known, loaded);
      assert.ok(!out.includes('feat-123456'), `${key}: ${out}`);
      assert.doesNotMatch(out, /removed/i);
      assert.ok(out.length > 0);
    }
  }
});

test('needs details: fields that are not ids pass through unchanged', () => {
  for (const [key, value] of [['description', 'Easy on the eyes'], ['status', 'Proposed'], ['text', GONE], ['identity', PART]]) {
    for (const loaded of [true, false]) assert.equal(detailValue(key, value, known, loaded), value);
  }
});

test('needs details: the page names components only from a list that loaded without an error', () => {
  const source = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(source, /const partsLoaded = !!parts\.data && !parts\.error;/);
  assert.match(source, /detailValue\(k, v, where, partsLoaded\)/);
  assert.doesNotMatch(source, /where\(v\) \|\| v/);
});

test('needs details: what "✕ No" does is visible text, tied to the button, and not only a title tooltip', () => {
  const source = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  for (const sentence of ['Mark it Rejected (kept so you remember). Undo is offered.', 'Move it to the Trash. Undo is offered.']) {
    const lines = source.split('\n').filter((l) => l.includes(sentence));
    assert.ok(lines.length > 0, `"${sentence}" is not in needs.tsx`);
    for (const l of lines) assert.doesNotMatch(l, /title=/, 'the sentence is in a title= attribute');
  }
  // The sentence is shown in a paragraph, and the button points at it.
  assert.match(source, /<p id=\{`no-help-\$\{g\.kind\}`\}[^>]*>.*NO_FEATURE.*NO_OTHER/);
  assert.match(source, /aria-describedby=\{`no-help-\$\{g\.kind\}`\}/);
  const button = source.split('\n').find((l) => l.includes('Say no to ${d.title}'))!;
  assert.ok(button.includes("'✕ No'"), 'the button keeps its label');
  assert.doesNotMatch(button, /title=/);
});

test('needs details: on screen, the feature "✕ No" sentence is text and its button points at it', async (t) => {
  const s = await screen(t);
  assert.ok(s.text().includes('Mark it Rejected (kept so you remember). Undo is offered.'), s.text());
  assert.ok(s.noButton().attributes['aria-describedby'], 'the button is not tied to the sentence');
  assert.ok(s.byId(s.noButton().attributes['aria-describedby']).textContent.includes('Undo is offered.'));
  assert.equal(s.noButton().attributes.title, undefined);
});
