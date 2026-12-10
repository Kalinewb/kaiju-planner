// "Mark as unclear" on the record form: what is marked, changed or cleared on screen is what ends up saved. The real
// form is drawn by React into just enough of a page and talks to a real server holding its records in memory.
// Controls are found by the words on them, so moving them around the form does not break these tests.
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
import type { Entity } from '../shared/schema.ts';
import { FakeNode } from './fake-page.ts';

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

/**
 * A feature form on a real, logged-in server: a new, empty one, or a saved feature already carrying `marks`.
 * `saved()` is the record as the server holds it, and `openQuestions()` the project's list of what is marked.
 */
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

  // Like the screens that hold the form: it is given the record as last saved.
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
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const node = (key: string): any => {
    const found = box.all().find((n: any) => n.nodeType === 1 && props(n)?.id === `f-${key}`);
    assert.ok(found, `no field "${key}" on screen: ${box.textContent}`);
    return found;
  };
  const labelOf = (key: string): string => box.all().find((n: any) => n.nodeName === 'LABEL' && props(n).htmlFor === `f-${key}`).textContent;
  const buttons = (words: RegExp, within: any = box): any[] => within.all().filter((n: any) => n.nodeName === 'BUTTON' && words.test(n.textContent));
  const select = (words: (name: string) => boolean): any => box.all().find((n: any) => n.nodeName === 'SELECT' && words(props(n)['aria-label'] ?? ''));
  const markOf = (key: string) => select((name) => name === `Mark ${labelOf(key)}`);
  const choose = (found: any, value: string) => act(async () => props(found).onChange({ target: { value } }));
  async function click(button: any, what: string) {
    assert.ok(button, `no ${what} on screen: ${box.textContent}`);
    assert.ok(!props(button).disabled, `the ${what} is greyed out`);
    await act(async () => { await props(button).onClick?.({ preventDefault() {}, stopPropagation() {} }); });
    await settle();
  }

  const view = {
    type: (key: string, value: string) => choose(node(key), value),
    /** The words of the mark chosen for a field, or nothing when it is not marked. */
    mark(key: string): string | undefined {
      const found = markOf(key);
      return found && found.options.find((o: any) => props(o).value === props(found).value).textContent;
    },
    /** Uses "Mark as unclear": the one under the field, or one for the whole form that then asks which field. */
    async markUnclear(key: string) {
      const [own] = buttons(/mark as unclear/i, node(key).parentNode);
      if (own) return click(own, 'button "Mark as unclear"');
      const label = labelOf(key);
      const list = select((name) => /as unclear/i.test(name))
        ?? box.all().find((n: any) => n.nodeName === 'SELECT' && n.options.some((o: any) => /as unclear/i.test(o.textContent)));
      if (list) {
        const option = list.options.find((o: any) => o.textContent === label);
        assert.ok(option, `"${label}" cannot be picked to mark as unclear: ${list.textContent}`);
        return choose(list, props(option).value ?? label);
      }
      await click(buttons(/as unclear/i)[0], 'button "Mark as unclear"');
      await click(box.all().find((n: any) => props(n)?.onClick && n.textContent === label), `choice "${label}"`);
    },
    async chooseMark(key: string, words: string) {
      const found = markOf(key);
      assert.ok(found, `"${key}" is not marked: ${box.textContent}`);
      const option = found.options.find((o: any) => o.textContent === words);
      assert.ok(option, `no mark "${words}": ${found.textContent}`);
      await choose(found, props(option).value);
    },
    clearMark: (key: string) => click(buttons(/^Clear mark$/, node(key).parentNode)[0], 'button "Clear mark"'),
    /** Presses Save or Create, which sends the form. */
    async send(name: 'Save' | 'Create') {
      const [button] = buttons(new RegExp(`^${name}$`));
      assert.ok(button && !props(button).disabled, `"${name}" cannot be pressed: ${box.textContent}`);
      const sent = box.all().find((n: any) => n.nodeName === 'FORM' && n.contains(button));
      await act(async () => props(sent).onSubmit({ preventDefault() {} }));
      await settle();
      assert.deepEqual(box.all().filter((n: any) => n.attributes.role === 'alert').map((n: any) => n.textContent), []);
    },
  };
  const saved = () => {
    const features = store.list({ project_id: project.id, kind: 'feature' });
    assert.equal(features.length, 1);
    return features[0];
  };
  const openQuestions = async () => {
    const overview = await (await fetch('/api/overview')).json();
    return overview[0].summary.openQuestions.map((q: any) => `${q.title}, ${q.field}: ${q.flag}`).sort();
  };
  return { view, saved, openQuestions };
}

test("'+ Mark as unclear' then Save stores the field as needing clarification", async (t) => {
  const { view, saved, openQuestions } = await form(t);
  assert.equal(view.mark('description'), undefined);
  await view.markUnclear('description');
  assert.equal(view.mark('description'), 'Needs clarification');
  assert.deepEqual(saved().flags, {}, 'nothing is stored before Save');
  await view.send('Save');

  assert.deepEqual(saved().flags, { description: 'clarify' });
  assert.equal(saved().data.description, TEXT.description);
  assert.deepEqual(await openQuestions(), ['Login, Description: clarify']);
});

test("choosing 'Not decided' then Save stores the field as not decided", async (t) => {
  const { view, saved, openQuestions } = await form(t, { description: 'clarify' });
  await view.chooseMark('description', 'Not decided');
  await view.send('Save');

  assert.deepEqual(saved().flags, { description: 'undecided' });
  assert.equal(view.mark('description'), 'Not decided');
  assert.deepEqual(await openQuestions(), ['Login, Description: undecided']);
});

test("'Clear mark' then Save removes that mark from the record and the open questions, and only that one", async (t) => {
  const { view, saved, openQuestions } = await form(t, { description: 'clarify', users: 'undecided' });
  assert.deepEqual(await openQuestions(), ['Login, Description: clarify', 'Login, Who should use it: undecided']);
  await view.clearMark('description');
  await view.send('Save');

  assert.deepEqual(saved().flags, { users: 'undecided' });
  assert.equal(saved().data.description, TEXT.description);
  assert.equal(view.mark('description'), undefined);
  assert.deepEqual(await openQuestions(), ['Login, Who should use it: undecided']);
});

test('saving after changing only other text keeps the marks', async (t) => {
  const marks = { description: 'clarify', users: 'undecided' } as const;
  const { view, saved, openQuestions } = await form(t, marks);
  await view.type('problem', 'Anyone can open the app.');
  await view.send('Save');

  assert.equal(saved().data.problem, 'Anyone can open the app.');
  assert.deepEqual(saved().flags, marks);
  assert.deepEqual(await openQuestions(), ['Login, Description: clarify', 'Login, Who should use it: undecided']);
});

test('creating a record with a marked field stores the mark', async (t) => {
  const { view, saved, openQuestions } = await form(t, 'new');
  await view.type('name', 'Passkeys');
  await view.markUnclear('users');
  await view.send('Create');

  assert.equal(saved().data.name, 'Passkeys');
  assert.deepEqual(saved().flags, { users: 'clarify' });
  assert.deepEqual(await openQuestions(), ['Passkeys, Who should use it: clarify']);
});
