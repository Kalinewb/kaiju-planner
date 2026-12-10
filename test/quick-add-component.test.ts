// The Quick add dialog starts at the component being looked at, so what is added shows up there.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`);
const { QuickAddDialog } = await load('quickadd.tsx');
const { dismiss } = await load('toast.tsx');
const { createRoot } = await import('react-dom/client');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** The dialog in a project with components A and B, closed, on the project's first page. */
async function setup(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = (name: string) => store.create({ kind: 'part', project_id: project.id, data: { name } });
  const a = part('Pond'); const b = part('Shed');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const query = url.split('?')[1];
    return new Response(JSON.stringify(init.method === 'POST' ? store.create(JSON.parse(String(init.body))) : store.list(Object.fromEntries(new URLSearchParams(query)))));
  }) as typeof fetch;
  let go!: (to: string) => void;
  let show!: (open: boolean) => void;
  function Host() {
    const [open, setOpen] = useState(false);
    go = useNavigate(); show = setOpen;
    return createElement(QuickAddDialog, { open, onClose: () => setOpen(false) });
  }
  const box = new FakeNode(1, 'DIV', page);
  const root = createRoot(box as unknown as Element);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // messages and reloads wait on timers
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; for (let i = 1; i < 50; i++) dismiss(i); });
  const settle = () => act(async () => { for (let i = 0; i < 10; i++) { t.mock.timers.tick(10); await new Promise((done) => setImmediate(done)); } });
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [`/p/${project.id}`] },
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Host) }))))));
  const one = (name: string): any => box.all().find((n) => n.nodeName === name);
  return {
    store, project, a, b,
    async open(path = '') { await act(async () => go(`/p/${project.id}${path}`)); await act(async () => show(true)); await settle(); },
    close: () => act(async () => show(false)),
    type: (title: string) => act(async () => { props(one('INPUT')).onChange({ target: { value: title } }); }),
    pick: (id: string) => act(async () => { props(one('SELECT')).onChange({ target: { value: id } }); }),
    shown: (): string => props(one('SELECT')).value,
    /** Saves, and returns the component the new record belongs to ('' for the whole project). */
    async save(title: string) {
      await act(async () => { props(one('FORM')).onSubmit({ preventDefault() {} }); });
      await settle();
      const saved = store.list({ project_id: project.id, kind: 'feature' }).find((e) => e.title === title);
      assert.ok(saved, `"${title}" was not saved`);
      return saved.data.part_id || '';
    },
  };
}

test('an empty dialog starts at the component in the address, or the whole project when there is none', async (t) => {
  const view = await setup(t);
  await view.open(`/n/${view.a.id}`);
  assert.equal(view.shown(), view.a.id);
  await view.type('Bench');
  assert.equal(await view.save('Bench'), view.a.id);
  await view.open();
  assert.equal(view.shown(), '');
  await view.type('Gate');
  assert.equal(await view.save('Gate'), '');
});

test('closed empty on one component and reopened on another, it follows the address', async (t) => {
  const view = await setup(t);
  await view.open(`/n/${view.a.id}`);
  await view.close();
  await view.open(`/n/${view.b.id}/issues`);
  assert.equal(view.shown(), view.b.id);
  await view.type('Bench');
  assert.equal(await view.save('Bench'), view.b.id);
});

test('a title kept from last time keeps its choice', async (t) => {
  const view = await setup(t);
  await view.open(`/n/${view.a.id}`);
  await view.type('Bench');
  await view.close();
  await view.open(`/n/${view.b.id}`);
  assert.equal(view.shown(), view.a.id);
  assert.equal(await view.save('Bench'), view.a.id);
});

test('another component can still be picked', async (t) => {
  const view = await setup(t);
  await view.open(`/n/${view.a.id}`);
  await view.pick(view.b.id);
  await view.type('Bench');
  assert.equal(view.shown(), view.b.id);
  assert.equal(await view.save('Bench'), view.b.id);
});

test('a component that was deleted elsewhere gives the whole project', async (t) => {
  const view = await setup(t);
  view.store.remove(view.a.id, true);
  await view.open(`/n/${view.a.id}`);
  assert.equal(view.shown(), '');
  await view.type('Bench');
  assert.equal(await view.save('Bench'), '');
});
