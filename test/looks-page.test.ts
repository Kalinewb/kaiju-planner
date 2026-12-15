// The Screenshots page, drawn the way a person sees it: its empty words, the component filter,
// the Plan vs reality card, what happens when files are chosen, and the screen when it cannot load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into.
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
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const looksFile: string = '../web/src/looks.tsx';
const { LooksPage } = await import(looksFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost } = await import(toastFile);

const project = { id: 'proj', kind: 'project', title: 'Garden', data: { name: 'Garden' } };
const rec = (kind: string, id: string, title: string, data: Record<string, string> = {}) => ({ id, kind, project_id: 'proj', title, status: '', data: { name: title, ...data }, created_at: '2026-01-01 10:00:00' });
const SHED = rec('part', 'p-shed', 'Shed'); const GATE = rec('part', 'p-gate', 'Gate');
const SHED_PIC = rec('shot', 's1', 'Shed front', { part_id: 'p-shed', file: 'f1', source: 'Real screenshot' });
const GATE_PIC = rec('shot', 's2', 'Gate front', { part_id: 'p-gate', file: 'f2', source: 'Real screenshot' });
const HOME = rec('page', 'd1', 'Home design', { part_id: 'p-shed' });

type Call = { method: string; url: string; body?: any };
const WHOLE = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
const props = (n: Node_): any => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))! as keyof Node_] as any;

/** Draws the Screenshots page with these records; every request goes to `calls`. `fail` makes the lists fail until it is turned off. */
async function draw(t: TestContext, records: any[], opts: { scope?: any; fail?: { on: boolean } } = {}) {
  const { createRoot } = await import('react-dom/client');
  const calls: Call[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const call: Call = { method, url: String(url) };
    if (typeof init.body === 'string') call.body = JSON.parse(init.body);
    calls.push(call);
    const reply = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status });
    if (method === 'GET' && String(url).startsWith('/api/entities?')) {
      if (opts.fail?.on) return reply({ error: 'The planner could not be reached.' }, 500);
      const kind = new URL(String(url), 'http://x').searchParams.get('kind');
      return reply(records.filter((r) => r.kind === kind));
    }
    if (method === 'POST' && url === '/api/files') return reply({ id: `file-${calls.length}`, url: '/x' });
    if (method === 'POST' && url === '/api/entities') return reply({ id: `new-${calls.length}` });
    return reply({ error: 'Unexpected request.' }, 404);
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  const all = (): Node_[] => box.all();
  t.after(async () => {
    // Messages live outside the page, so close them to leave the next test a clean corner.
    for (const b of all().filter((n) => n.attributes['aria-label'] === 'Dismiss')) await act(async () => props(b).onClick());
    await act(async () => root.unmount()); globalThis.fetch = realFetch;
  });
  const screen = createElement(ScopeContext.Provider, { value: opts.scope ?? WHOLE },
    createElement(MemoryRouter, { initialEntries: ['/looks'] },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
        createElement(Route, { path: '/looks', element: createElement('div', null, createElement(LooksPage), createElement(ToastHost)) })))));
  await act(async () => root.render(screen));
  const until = async (ready: () => boolean) => { for (let i = 0; i < 100 && !ready(); i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };
  const text = () => box.textContent;
  const toasts = () => all().filter((n) => n.attributes.role === 'status' || n.attributes.role === 'alert').map((n) => n.textContent.replace(/×$/, ''));
  const picker = () => all().find((n) => n.nodeName === 'INPUT' && !!n.attributes.accept)!;
  const choose = (files: { name: string; type: string }[]) => act(async () => { props(picker()).onChange({ target: { files, value: 'C:\\fakepath' } }); });
  return { calls, all, until, text, toasts, choose, reloaded: () => calls.filter((c) => c.method === 'GET' && c.url.includes('kind=shot')).length };
}
const loaded = (s: Awaited<ReturnType<typeof draw>>) => s.until(() => s.all().some((n) => n.nodeName === 'INPUT' && !!n.attributes.accept));

test('looks page: with no pictures it says so, and shows no Plan vs reality card', async (t) => {
  const s = await draw(t, [SHED]);
  await loaded(s);
  assert.match(s.text(), /No pictures yet\./);
  assert.doesNotMatch(s.text(), /No pictures yet for this component/);
  assert.doesNotMatch(s.text(), /Plan vs reality/);
});

test('looks page: with no pictures in a component, it says so for that component', async (t) => {
  const s = await draw(t, [SHED, GATE_PIC], { scope: { ...WHOLE, nodeId: 'p-shed', ids: new Set(['p-shed']) } });
  await loaded(s);
  assert.match(s.text(), /No pictures yet for this component\./);
  assert.doesNotMatch(s.text(), /Plan vs reality/);
});

test('looks page: a component shows only its own pictures', async (t) => {
  const records = [SHED, GATE, SHED_PIC, GATE_PIC];
  const whole = await draw(t, records);
  await loaded(whole);
  assert.match(whole.text(), /Shed front/); assert.match(whole.text(), /Gate front/);
  const one = await draw(t, records, { scope: { ...WHOLE, nodeId: 'p-shed', ids: new Set(['p-shed']) } });
  await loaded(one);
  assert.match(one.text(), /Shed front/);
  assert.doesNotMatch(one.text(), /Gate front/);
  assert.doesNotMatch(one.text(), /No pictures yet/);
});

test('looks page: with a picture and a design page, Plan vs reality offers both to choose', async (t) => {
  const s = await draw(t, [SHED, SHED_PIC, HOME]);
  await loaded(s);
  assert.match(s.text(), /Plan vs reality/);
  const choice = (label: string) => s.all().find((n) => n.nodeName === 'SELECT' && n.attributes['aria-label'] === label);
  assert.deepEqual(choice('Picture')?.options.map((o) => o.textContent), ['Shed front']);
  assert.deepEqual(choice('Design page')?.options.map((o) => o.textContent), ['Home design']);
});

test('looks page: choosing files that are not pictures says so and sends nothing', async (t) => {
  const s = await draw(t, [SHED, SHED_PIC]);
  await loaded(s);
  const before = s.calls.length;
  await s.choose([{ name: 'notes.txt', type: 'text/plain' }, { name: 'plan.pdf', type: 'application/pdf' }]);
  assert.ok(s.toasts().includes('Those are not pictures. PNG, JPEG, GIF and WEBP work.'), s.toasts().join(' | '));
  assert.deepEqual(s.calls.slice(before).filter((c) => c.method !== 'GET'), []);
});

test('looks page: two PNG files are uploaded and added one by one, named after their files', async (t) => {
  const s = await draw(t, [SHED, SHED_PIC]);
  await loaded(s);
  const before = s.calls.length;
  await s.choose([{ name: 'front-door_view.png', type: 'image/png' }, { name: 'Side.PNG', type: 'image/png' }]);
  await s.until(() => s.toasts().length > 0);
  const sent = s.calls.slice(before).filter((c) => c.method === 'POST');
  assert.equal(sent.filter((c) => c.url === '/api/files').length, 2);
  const created = sent.filter((c) => c.url === '/api/entities');
  assert.equal(created.length, 2);
  assert.deepEqual(created.map((c) => [c.body.kind, c.body.project_id, c.body.data.name]), [['shot', 'proj', 'front door view'], ['shot', 'proj', 'Side']]);
  assert.ok(created.every((c) => /^file-\d+$/.test(c.body.data.file)));
  assert.deepEqual(s.toasts(), ['Added 2 pictures.']);
});

test('looks page: when the pictures cannot be read, it says so and Try again reads them again', async (t) => {
  const fail = { on: true };
  const s = await draw(t, [SHED, SHED_PIC], { fail });
  await s.until(() => s.all().some((n) => n.attributes.role === 'alert'));
  assert.match(s.text(), /The planner could not be reached\./);
  const retry = s.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Try again');
  assert.ok(retry, 'the screen offers Try again');
  const before = s.reloaded();
  fail.on = false;
  await act(async () => props(retry!).onClick());
  await s.until(() => s.text().includes('Shed front'));
  assert.ok(s.reloaded() > before);
  assert.doesNotMatch(s.text(), /Try again/);
});
