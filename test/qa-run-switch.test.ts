// Leaving a checklist while its run is being saved, and coming back, must not let the old results be saved over it.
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
import { FakeNode, draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(FakeNode.prototype, { scrollIntoView() {} });
const load = async (file: string) => import(file);

const CHECKS = [{ id: 'a', text: 'Opens', state: 'pass', note: '' }, { id: 'b', text: 'Saves', state: 'fail', note: '' }];

/** Draws the QA page with two tested checklists. A run of the first is held until it is answered; other changes are not. */
async function show(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (name: string) => store.create({ kind: 'qa', project_id: project.id, data: { name, items: JSON.stringify(CHECKS) } });
  const first = make('Release check');
  make('Other check');
  const read = (url: string) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1])));
  const { QaPage } = await load('../web/src/qa.tsx');
  const box = await draw(t, createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) })))), read);
  const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((next) => setImmediate(next)); });

  const net = { answer: null as null | ((ok: boolean) => Promise<void>) };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const path = url.split('?')[0];
    if (!init.method || init.method === 'GET') return reply(path.endsWith(first.id) ? { entity: store.get(first.id) } : read(url));
    const body = JSON.parse(String(init.body));
    if (body.data.runs !== undefined) {
      const ok = await new Promise<boolean>((done) => { net.answer = async (v) => { done(v); await settle(); }; });
      if (!ok) throw new TypeError('fetch failed');
    }
    try { return reply(store.update(first.id, body)); }
    catch (e) {
      assert.ok(e instanceof HttpError, String(e));
      return reply({ error: e.message, ...(e.extra as object) }, e.status);
    }
  }) as typeof fetch;

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  /** Presses without waiting for what it started: a held save is not answered yet. */
  const press = async (name: string) => {
    const b = all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
    assert.ok(b, `no button "${name}"`);
    await act(async () => { props(b).onClick({}); });
    await settle();
  };
  const radios = (result: string) => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-label'] === result);
  return {
    net, store, first, press, settle,
    text: () => box.textContent as string,
    /** Whether the checks on screen can be changed. */
    off: () => all().some((n) => n.nodeName === 'FIELDSET' && n.attributes.disabled !== undefined && n.all().some((c: any) => c.attributes.role === 'radio')),
    ticked: () => all().filter((n) => n.attributes.role === 'radio' && n.attributes['aria-checked'] === 'true').map((n) => n.attributes['aria-label']),
    /** Ticks a check, as far as its button lets a press through. */
    async tick(check: number, result: string) { await act(async () => { props(radios(result)[check]).onClick({}); }); },
    async open(name: string) {
      const b = all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(name));
      await act(async () => { props(b).onClick({}); });
    },
    async newRun() { await press('Save and start a new run'); await press('Save and reset'); },
    states: () => (JSON.parse(store.get(first.id).data.items) as { state: string }[]).map((i) => i.state),
    runs: () => (JSON.parse(store.get(first.id).data.runs || '[]') as { pass: number; fail: number }[]).map((r) => [r.pass, r.fail]),
    async away() { await this.open('Other check'); await this.open('Release check'); await settle(); },
    /** Lets a tick still waiting to be saved go. */
    async wait() { await act(async () => { await new Promise((done) => setTimeout(done, 700)); }); await settle(); },
  };
}

const WAIT = /A new run is being saved\. You can change the checks again once it is saved\./;

test('QA: back during an unanswered new run, the checks are held and the reset is not written over', async (t) => {
  const view = await show(t);
  await view.newRun();
  await view.away();
  assert.match(view.text(), WAIT);
  assert.ok(view.off(), 'the checks cannot be changed yet');
  await view.tick(0, 'Skip');
  assert.deepEqual(view.ticked(), ['Pass', 'Fail']);

  await view.net.answer!(true);
  assert.deepEqual(view.ticked(), ['Not tested', 'Not tested']);
  assert.ok(!view.off());
  assert.doesNotMatch(view.text(), WAIT);
  assert.match(view.text(), /Past runs/);

  await view.tick(0, 'Skip');
  await view.wait();
  assert.deepEqual(view.states(), ['skip', 'todo']);
  assert.deepEqual(view.runs(), [[1, 1]]);
});

test('QA: back during a new run that then fails, the checks are kept and it says why', async (t) => {
  const view = await show(t);
  await view.newRun();
  await view.away();
  await view.net.answer!(false);
  assert.match(view.text(), /Could not save this run, so the checklist was not reset\. Check your connection and try again\./);
  assert.deepEqual(view.ticked(), ['Pass', 'Fail']);
  assert.deepEqual(view.states(), ['pass', 'fail']);
  assert.deepEqual(view.runs(), []);
  assert.ok(!view.off());
});

test('QA: a run that fails while another checklist is open says which checklist', async (t) => {
  const view = await show(t);
  const { ToastHost } = await load('../web/src/toast.tsx');
  const { createRoot } = await import('react-dom/client');
  const corner = (document as any).createElement('div');
  const root = createRoot(corner);
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ToastHost))));
  t.after(async () => { const { dismiss } = await load('../web/src/toast.tsx'); await act(async () => { for (let i = 1; i < 20; i++) dismiss(i); root.unmount(); }); });
  await view.newRun();
  await view.open('Other check');
  await view.net.answer!(false);
  assert.match(corner.textContent, /Checklist “Release check”: Could not save this run, so the checklist was not reset\./);
});
