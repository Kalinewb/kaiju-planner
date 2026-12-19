// "Mark a field as unclear" is offered once on a record form, not under every field. The real form is drawn by React
// into just enough of a page and talks to a real server holding its records in memory. Controls are found by their words.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';
import type { Entity } from '../shared/schema.ts';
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

// The shared page, plus what this form also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');

const TEXT: Record<string, string> = { description: 'People sign in with a password.', users: 'Everyone at home.' };

/** A feature form on a real server: a new one, or a saved feature already carrying `marks`. */
async function form(t: TestContext, marks: Record<string, 'clarify' | 'undecided'> | 'new' = {}) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const opened = marks === 'new' ? null : store.create({ kind: 'feature', project_id: project.id, data: { name: 'Login', ...TEXT }, flags: marks });

  function Page() {
    const [entity, setEntity] = useState<Entity | null>(opened);
    return createElement('div', null, createElement(ToastHost),
      createElement(EntityEditor, { entity: entity ?? undefined, kind: 'feature', projectId: project.id, onSaved: setEntity }));
  }
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(Page) }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => { for (let i = 1; i < 50; i++) dismiss(i); }); await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = screenSettler(box);
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const labelOf = (key: string): string => box.all().find((n: any) => n.nodeName === 'LABEL' && props(n).htmlFor === `f-${key}`).textContent;
  const selects = (words: RegExp): any[] => box.all().filter((n: any) => n.nodeName === 'SELECT' && words.test(props(n)['aria-label'] ?? ''));
  const buttons = (words: RegExp): any[] => box.all().filter((n: any) => n.nodeName === 'BUTTON' && words.test(n.textContent));
  const choose = (found: any, value: string) => act(async () => props(found).onChange({ target: { value } }));
  return {
    labelOf,
    /** Every control that offers to mark a field as unclear, whatever it looks like. */
    offers: () => [...selects(/as unclear/i), ...buttons(/as unclear/i)],
    list: () => selects(/^Mark a field as unclear$/i),
    marks: () => selects(/^Mark (?!a field as unclear)/i),
    clearButtons: () => buttons(/^Clear mark$/),
    props,
    choose,
    /** Picks a field in the one list, by the words shown for it. */
    async pick(label: string) {
      const [list] = selects(/^Mark a field as unclear$/i);
      const option = list.options.find((o: any) => o.textContent === label);
      assert.ok(option, `"${label}" cannot be picked: ${list.textContent}`);
      await choose(list, props(option).value);
      await settle();
    },
    optionsOf: (list: any): string[] => list.options.map((o: any) => o.textContent),
    async send(name: 'Save' | 'Create') {
      const [button] = buttons(new RegExp(`^${name}$`));
      assert.ok(button && !props(button).disabled, `"${name}" cannot be pressed: ${box.textContent}`);
      const sent = box.all().find((n: any) => n.nodeName === 'FORM' && n.contains(button));
      await act(async () => props(sent).onSubmit({ preventDefault() {} }));
      await settle();
    },
    saved: () => store.list({ project_id: project.id, kind: 'feature' })[0],
  };
}

const textFields = KINDS.feature.fields.filter((f) => !f.hidden && !f.futureOnly && f.type !== 'select' && f.type !== 'ref' && f.type !== 'date');

test('a form with several fields offers "Mark a field as unclear" once, and no "+ Mark as unclear" under the fields', async (t) => {
  const f = await form(t);
  assert.ok(textFields.length >= 4, 'the feature form has several fields that can be marked');
  assert.equal(f.offers().length, 1, 'one control for the whole form');
  assert.equal(f.list().length, 1);
  assert.equal(f.offers().filter((n: any) => n.nodeName === 'BUTTON').length, 0, 'no button repeated under each field');
  assert.deepEqual(f.optionsOf(f.list()[0]).slice(1), textFields.map((x) => x.label), 'every unmarked field can be picked, in form order');
});

test('the control is a select the keyboard reaches, at least 44 px high', async (t) => {
  const f = await form(t);
  const [list] = f.list();
  const className = f.props(list).className as string;
  assert.match(className, /\bmin-h-11\b/);
  assert.doesNotMatch(String(f.props(list).tabIndex ?? 0), /^-/);
  assert.ok(!f.props(list).disabled);
});

test('a field already marked keeps its own select and "Clear mark", and is no longer offered in the list', async (t) => {
  const f = await form(t, { description: 'clarify', users: 'undecided' });
  assert.equal(f.offers().length, 1, 'still one control for the form');
  assert.equal(f.marks().length, 2);
  assert.equal(f.clearButtons().length, 2);
  const names = f.marks().map((n: any) => f.props(n)['aria-label']).sort();
  assert.deepEqual(names, [`Mark ${f.labelOf('description')}`, `Mark ${f.labelOf('users')}`].sort());
  const offered = f.optionsOf(f.list()[0]);
  assert.ok(!offered.includes(f.labelOf('description')) && !offered.includes(f.labelOf('users')));
  assert.equal(offered.length, textFields.length - 2 + 1);
});

test('picking a field sets its "needs clarification" mark, which Save stores', async (t) => {
  const f = await form(t);
  await f.pick(f.labelOf('users'));
  const [own] = f.marks();
  assert.equal(f.props(own)['aria-label'], `Mark ${f.labelOf('users')}`);
  assert.equal(f.props(own).value, 'clarify');
  assert.ok(!f.optionsOf(f.list()[0]).includes(f.labelOf('users')), 'a marked field leaves the list');
  assert.equal(f.offers().length, 1);
  assert.deepEqual(f.saved().flags, {}, 'nothing is stored before Save');
  await f.send('Save');
  assert.deepEqual(f.saved().flags, { users: 'clarify' });
});

test('clearing a mark puts the field back in the list', async (t) => {
  const f = await form(t, { users: 'clarify' });
  await act(async () => { await f.props(f.clearButtons()[0]).onClick({ preventDefault() {} }); });
  assert.ok(f.optionsOf(f.list()[0]).includes(f.labelOf('users')));
  assert.equal(f.marks().length, 0);
});

test('the control goes away once every field is marked', async (t) => {
  const f = await form(t, Object.fromEntries(textFields.map((x) => [x.key, 'clarify' as const])));
  assert.equal(f.offers().length, 0);
  assert.equal(f.marks().length, textFields.length);
});
