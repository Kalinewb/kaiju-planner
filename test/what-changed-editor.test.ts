// "Show what changed" on the edit form and the read view: the saved text compared with the approved one, in place.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router-dom';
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

Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ReadView } = await load('../web/src/read-view.tsx');

type Case = {
  on?: boolean;
  /** Whether the feature was approved before it was edited. */
  approved?: boolean;
  /** Edits saved after that. `lawn` stands for the id of the second component. */
  edit?: (lawn: string) => Record<string, string>;
};

/** Draws one of the two screens for a feature that was approved and then edited. */
async function screen(t: TestContext, where: 'form' | 'read', c: Case = {}) {
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = (name: string) => store.create({ kind: 'part', project_id: project.id, data: { name } }).id;
  const watering = part('Watering'); const lawn = part('Lawn');
  const { id } = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Timer', description: 'Water the plants every day', part_id: watering } });
  if (c.approved ?? true) store.approve(id);
  store.update(id, { data: c.edit ? c.edit(lawn) : { description: 'Water the plants every morning' } });
  const entity = store.get(id);
  const parts = store.list({ project_id: project.id, kind: 'part' });
  const on = c.on ?? true;

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(url.endsWith('/experimental') ? { what_changed: on } : []))) as typeof fetch;
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const element = where === 'form'
    ? createElement(RouterProvider, { router: createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { entity, kind: 'feature', projectId: project.id, options: { part: parts }, onSaved: () => {} }) }]) })
    : createElement(MemoryRouter, null, createElement(ReadView, { entity, openIssues: 0, onChanged: () => {}, compare: on, parts }));
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  await act(async () => root.render(element));
  await settle();

  const all = (name: string): any[] => box.all().filter((n: any) => n.nodeName === name);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (words: string) => all('BUTTON').find((b) => b.textContent === words);
  const run = async (f: () => unknown) => { await act(async () => { await f(); }); await settle(); };
  return {
    lawn, all, button, text: () => box.textContent as string,
    press: (words: string) => { const b = button(words); assert.ok(b, `no button "${words}"`); return run(() => props(b).onClick()); },
    type: (key: string, value: string) => run(() => props(box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`)).onChange({ target: { value } })),
  };
}

const UNSAVED = /Text you typed since the last save is not shown here\./;

for (const where of ['form', 'read'] as const) {
  test(`${where}: Show what changed opens and closes the comparison`, async (t) => {
    const s = await screen(t, where);
    const closed = s.button('Show what changed');
    assert.equal(closed.attributes['aria-expanded'], 'false');
    assert.match(closed.attributes.class, /\bmin-h-11\b/);
    assert.equal(s.all('DEL').length + s.all('INS').length, 0);
    await s.press('Show what changed');
    assert.equal(s.button('Hide what changed').attributes['aria-expanded'], 'true');
    assert.deepEqual(s.all('DEL').map((n) => n.textContent), ['removed: day']);
    assert.deepEqual(s.all('INS').map((n) => n.textContent), ['added: morning']);
    assert.doesNotMatch(s.text(), UNSAVED);
    await s.press('Hide what changed');
    assert.equal(s.button('Show what changed').attributes['aria-expanded'], 'false');
    assert.equal(s.all('DEL').length, 0);
  });

  test(`${where}: a moved feature names the components, and the whole text has no ids`, async (t) => {
    const s = await screen(t, where, { edit: (lawn) => ({ part_id: lawn }) });
    await s.press('Show what changed');
    assert.match(s.text(), /Component it belongs to: Was: Watering\. Now: Lawn\./);
    await s.press('Show the whole text');
    assert.match(s.all('DL')[0].textContent, /Component it belongs to: Lawn/);
    assert.ok(!s.all('DL')[0].textContent.includes(s.lawn));
  });

  test(`${where}: no button with the setting off, with nothing approved before, or with nothing changed`, async (t) => {
    for (const c of [{ on: false }, { approved: false }, { edit: () => ({}) }]) {
      const s = await screen(t, where, c);
      assert.equal(s.button('Show what changed'), undefined, JSON.stringify(c));
    }
  });
}

test('form: unsaved typing is said to be left out, only while there is some', async (t) => {
  const s = await screen(t, 'form');
  await s.press('Show what changed');
  assert.doesNotMatch(s.text(), UNSAVED);
  await s.type('description', 'Water the plants every night');
  assert.match(s.text(), UNSAVED);
  assert.deepEqual(s.all('INS').map((n) => n.textContent), ['added: morning'], 'the saved text is what is compared');
  await s.type('description', 'Water the plants every morning');
  assert.doesNotMatch(s.text(), UNSAVED);
});
