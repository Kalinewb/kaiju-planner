// "Paste a list": a pasted list opens a panel, and each ticked line is added on its own.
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
import { draw } from './fake-page.ts';
import { unsaved } from '../web/src/unsaved.ts';
import { readNotes, addNote } from '../web/src/held-notes.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); } } });

const quickFile: string = '../web/src/quickadd.tsx';
const toastFile: string = '../web/src/toast.tsx';
const LIST = '- Login\n2. Search\n[ ] Export\n';

interface Options { dialog?: boolean; on?: boolean; deviceSwitch?: boolean }

async function show(t: TestContext, { dialog = false, on = true, deviceSwitch = false }: Options = {}) {
  kept.clear();
  if (deviceSwitch) kept.set('kaiju-offline-notes-on', '1');
  // React looks for the page as it loads, and draw() makes it: so Quick add is loaded after a first, empty one.
  await draw(t, createElement('div'), () => null);
  const { QuickAdd, QuickAddDialog } = await import(quickFile);
  const { ToastHost, dismiss } = await import(toastFile);
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Pond' } });
  const sent: { kind: string; name: string; part_id: string }[] = [];
  /** `fail`: this create (1 is the first) is refused, or never reaches the planner. `hold`: creates wait here. */
  const planner: { fail?: number; lost?: boolean; hold?: Promise<void> } = {};
  let closed = 0;
  const shown = dialog ? createElement(QuickAddDialog, { open: true, onClose: () => { closed++; } }) : createElement(QuickAdd, { partId: part.id });
  const context = { project, expState: { four_places: false, paste_list: on } };
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: [dialog ? `/p/${project.id}/n/${part.id}` : '/'] },
    createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context }) },
      createElement(Route, { path: '/p/:pid/n/:nid', element: shown }), createElement(Route, { path: '*', element: shown })))),
    (url) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1]))));
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const [path, query] = url.split('?');
    assert.equal(path, '/api/entities');
    if (init.method !== 'POST') return new Response(JSON.stringify(store.list(Object.fromEntries(new URLSearchParams(query)))));
    const body = JSON.parse(String(init.body));
    sent.push({ kind: body.kind, name: body.data.name, part_id: body.data.part_id });
    await planner.hold;
    if (planner.fail === sent.length) {
      if (planner.lost) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ error: 'The planner is busy' }), { status: 500 });
    }
    return new Response(JSON.stringify(store.create(body)));
  }) as typeof fetch;
  t.after(() => { for (let i = 1; i < 80; i++) dismiss(i); });
  const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((done) => setTimeout(done, 1)); });
  // The code for the panel is fetched once the switch is seen to be on.
  await settle();

  const all = (): any[] => box.all() as any[];
  const reactProps = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const input = () => all().find((n) => n.nodeName === 'INPUT' && reactProps(n).type !== 'checkbox');
  const form = () => all().find((n) => n.nodeName === 'FORM');
  const panel = () => all().find((n) => n.attributes.role === 'group');
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const ticks = () => all().filter((n) => n.nodeName === 'INPUT' && reactProps(n).type === 'checkbox');
  return {
    store, project, part, sent, planner, panel, button, ticks,
    closed: () => closed,
    text: () => box.textContent as string,
    heading: () => all().find((n) => n.nodeName === 'H3')?.textContent as string | undefined,
    lines: () => ticks().map((n) => [n.parentNode.textContent as string, reactProps(n).checked as boolean]),
    value: () => reactProps(input()).value as string,
    css: (n: any) => (reactProps(n).className ?? '') as string,
    props: reactProps,
    /** Pastes `text` into the box, over the selection (at the end unless given); says whether the browser's own paste was stopped. */
    async paste(text: string, selection?: [number, number]) {
      let stopped = false;
      const value = reactProps(input()).value as string;
      const [selectionStart, selectionEnd] = selection ?? [value.length, value.length];
      await act(async () => { reactProps(input()).onPaste?.({ currentTarget: { value, selectionStart, selectionEnd }, preventDefault() { stopped = true; }, clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') } }); });
      return stopped;
    },
    async press(name: string, times = 1) {
      const b = button(name);
      assert.ok(b, `no button "${name}": ${box.textContent}`);
      const click = reactProps(b).onClick;
      await act(async () => { for (let i = 0; i < times; i++) click(); });
      await settle();
    },
    async choose(name: string) { await act(async () => { reactProps(all().find((n) => n.attributes.role === 'radio' && n.textContent === name)).onClick(); }); },
    async pickPart(id: string) { await act(async () => { reactProps(all().find((n) => n.nodeName === 'SELECT')).onChange({ target: { value: id } }); }); },
    async untick(index: number) { await act(async () => { reactProps(ticks()[index]).onChange({ target: { checked: false } }); }); },
    async type(text: string) { await act(async () => { reactProps(input()).onChange({ target: { value: text } }); }); },
    /** Escape in the box: the form hears it first, then the dialog unless the form kept it. */
    async escape() {
      let stopped = false;
      const e = { key: 'Escape', nativeEvent: {}, stopPropagation() { stopped = true; }, preventDefault() {} };
      await act(async () => { reactProps(form()).onKeyDown?.(e); });
      if (!stopped && dialog) await act(async () => { reactProps(all().find((n) => n.attributes.role === 'dialog')).onKeyDown(e); });
    },
    dirty: () => unsaved.mustAsk({ by: 'leaving the app' }),
    settle,
  };
}

const titles = (view: Awaited<ReturnType<typeof show>>) => view.sent.map((s) => s.name);

for (const dialog of [false, true]) {
  const where = dialog ? 'the dialog' : 'the one-line form';

  test(`paste in ${where}: with the switch off the browser pastes as usual`, async (t) => {
    const view = await show(t, { dialog, on: false });
    assert.equal(await view.paste(LIST), false);
    assert.equal(view.panel(), undefined);
  });

  test(`paste in ${where}: one line, or no plain text, is not intercepted`, async (t) => {
    const view = await show(t, { dialog });
    for (const text of ['Just one idea', '- Same\n- same', '']) assert.equal(await view.paste(text), false, text);
    assert.equal(view.panel(), undefined);
  });

  test(`paste in ${where}: the panel asks with the word the picker shows, every line ticked`, async (t) => {
    const view = await show(t, { dialog });
    assert.equal(await view.paste(LIST), true);
    assert.equal(view.heading(), 'Add these 3 as separate ideas?');
    assert.deepEqual(view.lines(), [['Login', true], ['Search', true], ['Export', true]]);
    assert.ok(view.button('Add 3 ideas'));
    for (const [name, word] of [['Issue', 'issues'], ['Task', 'tasks']]) {
      await view.choose(name);
      assert.equal(view.heading(), `Add these 3 as separate ${word}?`);
      assert.ok(view.button(`Add 3 ${word}`));
    }
    assert.equal(view.sent.length, 0);
  });

  test(`paste in ${where}: only the ticked lines are added, in order, to the component`, async (t) => {
    const view = await show(t, { dialog });
    await view.paste(LIST);
    await view.untick(1);
    await view.press('Add 2 ideas');
    assert.deepEqual(view.sent, [{ kind: 'feature', name: 'Login', part_id: view.part.id }, { kind: 'feature', name: 'Export', part_id: view.part.id }]);
    assert.equal(view.panel(), undefined);
    assert.match(view.text(), /Added 2 ideas/);
    assert.ok(view.button('Open'));
    assert.equal(view.dirty(), false);
    assert.equal(view.closed(), 0);
  });

  test(`paste in ${where}: a second press while adding sends nothing more, and the progress is said`, async (t) => {
    const view = await show(t, { dialog });
    await view.paste(LIST);
    let release!: () => void;
    view.planner.hold = new Promise<void>((done) => { release = done; });
    await view.press('Add 3 ideas', 2);
    assert.equal(view.sent.length, 1);
    assert.ok(view.button('Adding 1 of 3…'));
    assert.match(view.text(), /Adding 1 of 3….*Adding 1 of 3…/);
    await view.escape();
    assert.ok(view.panel(), 'Escape leaves a list that is being added');
    release();
    await view.settle();
    assert.deepEqual(titles(view), ['Login', 'Search', 'Export']);
  });

  test(`paste in ${where}: a failure stops there, and the rest stays ticked to try again`, async (t) => {
    const view = await show(t, { dialog, deviceSwitch: true });
    await view.paste(LIST);
    view.planner.fail = 2;
    await view.press('Add 3 ideas');
    assert.deepEqual(titles(view), ['Login', 'Search']);
    assert.deepEqual(view.lines(), [['Search', true], ['Export', true]]);
    assert.match(view.text(), /Added 1 of 3\. The other 2 were not added: The planner is busy\. Press Add 2 ideas to try again\./);
    assert.equal(view.button('Keep on this device'), undefined, 'the planner answered');
    await view.press('Add 2 ideas');
    assert.deepEqual(view.store.list({ project_id: view.project.id, kind: 'feature' }).map((e) => e.title).sort(), ['Export', 'Login', 'Search']);
    assert.equal(view.panel(), undefined);
  });

  test(`paste in ${where}: Cancel and Escape close only the panel and leave the box as it was`, async (t) => {
    const view = await show(t, { dialog });
    await view.type('Half an idea');
    await view.paste(LIST);
    await view.press('Cancel');
    assert.equal(view.panel(), undefined);
    assert.equal(view.value(), 'Half an idea');
    await view.paste(LIST);
    await view.escape();
    assert.equal(view.panel(), undefined);
    assert.equal(view.value(), 'Half an idea');
    assert.equal(view.closed(), 0, 'the dialog stays open');
    assert.equal(view.sent.length, 0);
  });

  test(`paste in ${where}: an open panel counts as unsaved`, async (t) => {
    const view = await show(t, { dialog });
    assert.equal(view.dirty(), false);
    await view.paste(LIST);
    assert.equal(view.dirty(), true);
    await view.escape();
    assert.equal(view.dirty(), false);
  });

  test(`paste in ${where}: Paste as one line puts the joined lines in the box`, async (t) => {
    const view = await show(t, { dialog });
    await view.paste(LIST);
    await view.press('Paste as one line');
    assert.equal(view.value(), 'Login Search Export');
    assert.equal(view.panel(), undefined);
    assert.equal(view.sent.length, 0);
  });

  test(`paste in ${where}: Paste as one line keeps what was typed and replaces only the selection`, async (t) => {
    const view = await show(t, { dialog });
    await view.type('Half an idea: ');
    await view.paste(LIST);
    await view.press('Paste as one line');
    assert.equal(view.value(), 'Half an idea: Login Search Export');
    await view.type('Plan THIS soon');
    await view.paste('One\nTwo', [5, 9]);
    await view.press('Paste as one line');
    assert.equal(view.value(), 'Plan One Two soon');
  });

  test(`paste in ${where}: words typed while the panel is open stay when pasting as one line`, async (t) => {
    const view = await show(t, { dialog });
    await view.type('Old words');
    await view.paste('One\nTwo', [0, 9]);
    await view.type('New words');
    await view.press('Paste as one line');
    assert.equal(view.value(), 'New words One Two');
  });
}

test('paste: the dialog adds to the component chosen in it', async (t) => {
  const view = await show(t, { dialog: true });
  await view.pickPart('');
  await view.paste('One\nTwo');
  await view.press('Add 2 ideas');
  assert.deepEqual(view.sent.map((s) => s.part_id), ['', '']);
});

test('paste: out of reach with the device switch on, the rest can be kept with their project and component', async (t) => {
  const view = await show(t, { deviceSwitch: true });
  await view.paste(LIST);
  Object.assign(view.planner, { fail: 2, lost: true });
  await view.press('Add 3 ideas');
  await view.press('Keep on this device');
  assert.deepEqual(readNotes().notes.map((n) => [n.text, n.kind, n.project_id, n.part_id]),
    [['Search', 'feature', view.project.id, view.part.id], ['Export', 'feature', view.project.id, view.part.id]]);
  assert.equal(view.panel(), undefined);
  assert.match(view.text(), /Kept 2 on this device/);
});

test('paste: a device list that is nearly full takes what fits, and the rest stays in the panel', async (t) => {
  const view = await show(t, { deviceSwitch: true });
  for (let i = 0; i < 49; i++) addNote({ text: `Old ${i}`, kind: 'feature' });
  await view.paste(LIST);
  Object.assign(view.planner, { fail: 1, lost: true });
  await view.press('Add 3 ideas');
  await view.press('Keep on this device');
  assert.equal(readNotes().notes.at(-1)!.text, 'Login');
  assert.deepEqual(view.lines(), [['Search', true], ['Export', true]]);
  assert.match(view.text(), /This device already keeps 50 notes/);
});

test('paste: a second list does not replace one that is still waiting', async (t) => {
  const view = await show(t);
  await view.paste(LIST);
  assert.equal(await view.paste('Other\nList'), true);
  assert.equal(view.heading(), 'Add these 3 as separate ideas?');
  assert.match(view.text(), /Add or cancel the list below first/);
});

test('paste: lines past 50 are counted, nothing ticked greys the button, and targets are finger sized', async (t) => {
  const view = await show(t);
  await view.paste(Array.from({ length: 62 }, (_, i) => `Line ${i}`).join('\n'));
  assert.match(view.text(), /12 more lines were left out\. Paste them after these\./);
  assert.equal(view.ticks().length, 50);
  assert.match(view.css(view.ticks()[0].parentNode), /\bmin-h-11\b/);
  for (const name of ['Add 50 ideas', 'Paste as one line', 'Cancel']) assert.match(view.css(view.button(name)), /\bmin-h-11\b/, name);
  for (let i = 0; i < 50; i++) await view.untick(i);
  assert.equal(view.props(view.button('Add 0 ideas')).disabled, true);
});
