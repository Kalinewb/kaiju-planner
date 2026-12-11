// While a QA run is being saved, the button says so, and a second press on either button sends nothing.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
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

/** Draws the QA page with two tested checklists. A save of the first is held until it is answered. */
async function show(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (name: string) => store.create({ kind: 'qa', project_id: project.id, data: { name, items: JSON.stringify([{ id: 'a', text: 'Opens', state: 'pass', note: '' }]) } });
  const first = make('Release check'), other = make('Other check');
  const read = (url: string) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1])));
  const { QaPage } = await load('../web/src/qa.tsx');
  const box = await draw(t, createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(QaPage) })))), read);

  const net = { sent: 0, answer: null as null | ((ok: boolean) => Promise<void>) };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (!init.method || init.method === 'GET') return new Response(JSON.stringify(read(url)));
    net.sent++;
    const ok = await new Promise<boolean>((done) => { net.answer = async (v) => { await act(async () => { done(v); for (let i = 0; i < 8; i++) await new Promise((next) => setImmediate(next)); }); }; });
    if (!ok) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(store.update(first.id, JSON.parse(String(init.body)))));
  }) as typeof fetch;

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const buttons = () => box.all().filter((n) => n.nodeName === 'BUTTON');
  const button = (name: string) => { const b = buttons().find((n) => n.textContent === name); assert.ok(b, `no button "${name}"`); return b; };
  /** Presses without waiting for what it started: a held save is not answered yet. */
  const press = async (name: string) => { const b = button(name); await act(async () => { props(b).onClick({}); }); };
  return {
    net, press, button, props,
    open: async (name: string) => { const b = buttons().find((n) => n.textContent.startsWith(name))!; await act(async () => { props(b).onClick({}); }); },
    /** The two run buttons, as they read now and whether they can be pressed. */
    runButtons: () => buttons().filter((n) => /^(Save this run|Save and start a new run|Saving…)$/.test(n.textContent)).map((n) => [n.textContent, !!props(n).disabled]),
    runs: () => (JSON.parse(store.get(first.id).data.runs || '[]') as unknown[]).length,
    other,
  };
}

const IDLE = [['Save this run', false], ['Save and start a new run', false]];
const SAVING_RUN = [['Saving…', true], ['Save and start a new run', true]];
const SAVING_NEW_RUN = [['Save this run', true], ['Saving…', true]];

for (const ok of [true, false]) {
  const after = ok ? 'success' : 'failure';

  test(`QA: “Save this run” reads Saving… and ignores a second press, until ${after}`, async (t) => {
    const view = await show(t);
    assert.deepEqual(view.runButtons(), IDLE);
    // Two presses before the screen is drawn again, as a double click can do.
    const { onClick } = view.props(view.button('Save this run'));
    await act(async () => { onClick({}); onClick({}); });
    assert.deepEqual(view.runButtons(), SAVING_RUN);
    assert.equal(view.net.sent, 1);
    await view.net.answer!(ok);
    assert.deepEqual(view.runButtons(), IDLE);
    assert.equal(view.runs(), ok ? 1 : 0);
  });

  test(`QA: “Save and start a new run” reads Saving… until ${after}`, async (t) => {
    const view = await show(t);
    await view.press('Save and start a new run');
    const { onClick } = view.props(view.button('Save and reset'));
    await act(async () => { onClick({}); onClick({}); });
    assert.deepEqual(view.runButtons(), SAVING_NEW_RUN);
    assert.equal(view.net.sent, 1);
    await view.net.answer!(ok);
    assert.deepEqual(view.runButtons(), IDLE);
    assert.equal(view.runs(), ok ? 1 : 0);
  });
}

test('QA: a run still being saved stays off after opening another checklist and coming back', async (t) => {
  const view = await show(t);
  await view.press('Save this run');
  await view.open('Other check');
  assert.deepEqual(view.runButtons(), IDLE, 'another checklist can still be saved');
  await view.open('Release check');
  assert.deepEqual(view.runButtons(), SAVING_RUN);
  await view.net.answer!(true);
  assert.deepEqual(view.runButtons(), IDLE);
  assert.equal(view.net.sent, 1);
});
