// An open draft on "Needs you" is read again, so the owner approves the text they read.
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
const GONE = 'This item is not here any more. It may be in the Trash.';
type Answer = 'works' | 'offline' | 'gone' | 'waits';

/**
 * Draws "Needs you" with two draft features, A and B. `server.details` says how a request for A's details is
 * answered. A held request answers with the text as it was when asked; `server.held` lets each one go.
 */
async function screen(t: { after(f: () => unknown): void }) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const draft = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name, description: `First text of ${name}` } });
  const a = draft('Draft A'); const b = draft('Draft B');
  const server = { details: 'works' as Answer, asked: 0, held: [] as (() => void)[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path.endsWith('/approve-many')) {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      for (const id of ids) store.approve(id);
      return new Response(JSON.stringify({ approved: ids.length, ids, skipped: [] }), { headers: { 'content-type': 'application/json' } });
    }
    if (path !== `/api/entities/${a.id}`) return new Response('[]');
    server.asked++;
    const how = server.details;
    const body = JSON.stringify({ entity: store.get(a.id), revisions: [], referencedBy: [] });
    if (how === 'offline') throw new TypeError('fetch failed');
    if (how === 'gone') return new Response('{"error":"Not found"}', { status: 404 });
    if (how === 'waits') await new Promise<void>((done) => { server.held.push(done); });
    return new Response(body);
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  // Long enough for the second reload that follows a change (api.ts waits 60 ms before it).
  const settle = (ms = 0) => act(async () => new Promise((done) => setTimeout(done, ms)));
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
  const retry = () => buttons().find((x) => x.textContent === 'Try again');
  return {
    server, retry, press, settle,
    text: () => box.textContent as string,
    change: (description: string) => { store.update(a.id, { data: { description } }); },
    /** Presses A's name, which opens and closes it. */
    toggle: () => press(buttons().find((x) => x.textContent.startsWith('Draft A'))),
    /** Approves B, which reads the list again. */
    async approveB() {
      await press(buttons().find((x) => x.attributes['aria-label'] === `Approve ${b.data.name}`));
      await settle(100);
      assert.equal(store.get(b.id).status === b.status, false, 'B was not approved');
    },
  };
}

test('needs fresh details: an open draft shows its new text after the list reloads', async (t) => {
  const s = await screen(t);
  await s.toggle();
  assert.match(s.text(), /Description: First text of Draft A/);
  s.change('Changed by Claude');
  await s.approveB();
  assert.match(s.text(), /Changed by Claude/);
  assert.doesNotMatch(s.text(), /Description: First text of Draft A/);
});

test('needs fresh details: a closed draft is not read when the list reloads', async (t) => {
  const s = await screen(t);
  await s.toggle();
  await s.toggle();
  await s.approveB();
  assert.equal(s.server.asked, 1);
});

test('needs fresh details: opening a draft again shows the newest text', async (t) => {
  const s = await screen(t);
  await s.toggle();
  for (const text of ['Second text', 'Third text']) {
    await s.toggle();
    s.change(text);
    await s.toggle();
    assert.ok(s.text().includes(text), s.text());
  }
});

for (const [when, readAgain] of [
  ['reopening', async (s: Awaited<ReturnType<typeof screen>>) => { await s.toggle(); await s.toggle(); }],
  ['a list reload', (s: Awaited<ReturnType<typeof screen>>) => s.approveB()],
] as const) {
  test(`needs fresh details: while the read after ${when} runs, the old text stays and Loading… is not shown`, async (t) => {
    const s = await screen(t);
    await s.toggle();
    s.change('Newer text');
    s.server.details = 'waits';
    await readAgain(s);
    assert.ok(s.server.held.length > 0, 'no new read is running');
    assert.match(s.text(), /Description: First text of Draft A/);
    assert.ok(!s.text().includes('Loading…'));
    for (const done of s.server.held) done();
    await s.settle();
    assert.match(s.text(), /Newer text/);
    assert.doesNotMatch(s.text(), /Description: First text of Draft A/);
  });

  test(`needs fresh details: a failed read after ${when} keeps the old text and offers Try again`, async (t) => {
    const s = await screen(t);
    await s.toggle();
    s.change('Newer text');
    s.server.details = 'offline';
    await readAgain(s);
    assert.match(s.text(), /Description: First text of Draft A/);
    assert.ok(s.text().includes(FAILED), s.text());
    assert.ok(!s.text().includes('Loading…'));
    s.server.details = 'waits';
    await s.press(s.retry());
    assert.match(s.text(), /Description: First text of Draft A/);
    assert.ok(!s.text().includes('Loading…'));
    s.server.held.at(-1)!();
    await s.settle();
    assert.match(s.text(), /Newer text/);
    assert.ok(!s.text().includes(FAILED));
    assert.equal(s.retry(), undefined);
  });

  test(`needs fresh details: a draft found deleted after ${when} says so instead of showing its old text`, async (t) => {
    const s = await screen(t);
    await s.toggle();
    s.server.details = 'gone';
    await readAgain(s);
    assert.ok(s.text().includes(GONE), s.text());
    assert.doesNotMatch(s.text(), /Description: First text of Draft A/);
    assert.ok(!s.text().includes('Loading…'));
  });
}

for (const older of ['works', 'fails'] as const) {
  test(`needs fresh details: an older read that ${older} late does not touch the newer text`, async (t) => {
    const s = await screen(t);
    // The older read is held, then let go either with its old text or with a lost connection.
    let release: () => void;
    if (older === 'works') {
      s.server.details = 'waits';
      await s.toggle();
      release = s.server.held[0];
    } else {
      const answer = globalThis.fetch;
      let drop = () => {};
      globalThis.fetch = (() => new Promise((_, fail) => { drop = () => fail(new TypeError('fetch failed')); })) as typeof fetch;
      await s.toggle();
      globalThis.fetch = answer;
      release = () => drop();
    }
    await s.toggle();
    s.change('Newer text');
    s.server.details = 'works';
    await s.toggle();
    assert.match(s.text(), /Newer text/);
    release();
    await s.settle();
    assert.match(s.text(), /Newer text/);
    assert.doesNotMatch(s.text(), /Description: First text of Draft A/);
    assert.ok(!s.text().includes(FAILED));
  });
}
