// "Draw from your code" on the Design tab (experimental, pages_from_code): shown only while the setting is on,
// with the words to paste into Claude Code and a Copy button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { DesignPage } = await load('../web/src/designer.tsx');

class Node_ extends FakeNode {
  contains(n: FakeNode) { return n === this || this.all().includes(n); }
  scrollIntoView() {}
  focus() { doc.activeElement = this; }
  get isConnected(): boolean { return true; }
  select() {} setSelectionRange() {} remove() { this.parentNode?.removeChild(this); }
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
doc.body = doc.createElement('body');
doc.execCommand = () => false;
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const clipboard = { refuse: false, copied: [] as string[] };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'node', clipboard: { writeText: async (text: string) => { if (clipboard.refuse) throw new Error('NotAllowedError'); clipboard.copied.push(text); } } } });

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

type Options = { on?: boolean; pages?: number; repo?: string };

/** Draws the Design tab of the component "Corners" and lets you use it. */
async function design(t: { after(f: () => unknown): void }, { on = true, pages = 0, repo }: Options = {}) {
  const { createRoot } = await import('react-dom/client');
  const list = Array.from({ length: pages }, (_, i) => ({ id: `p${i}`, kind: 'page', title: `Page ${i + 1}`, updated_at: '1', data: { part_id: 'c', elements: '[]' } }));
  const part = { id: 'c', kind: 'part', title: 'Corners', data: repo === undefined ? {} : { repo } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(
    url.startsWith('/api/entities/c') ? { entity: part } : url.includes('kind=page') ? list : []))) as typeof fetch;
  const project = { id: 'x', title: 'OLED corners' };
  const expState = { pages_from_code: on };
  const scope = { nodeId: 'c', includeInside: false, ids: null, base: '', projectBase: '' };
  const frame = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project, expState } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/design', element: createElement(DesignPage) }] }], { initialEntries: ['/design'] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const all = (): any[] => box.all();
  const button = (label: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  const dialog = (label: string) => all().find((n) => n.attributes['aria-label'] === label && n.attributes.role === 'dialog');
  const first = pages ? 'Page ▾' : 'Add the first page';
  for (let i = 0; i < 200 && !button(first); i++) await wait();
  assert.ok(button(first), box.textContent);
  await wait();
  const press = async (label: string) => {
    const n = button(label) ?? all().find((x) => x.nodeName === 'BUTTON' && x.textContent.startsWith(label));
    assert.ok(n, `no button ${label}: ${box.textContent}`);
    await act(async () => props(n).onClick({ currentTarget: n }));
    await wait();
    return n;
  };
  return { box, button, dialog, press };
}

const request = (from: string) => `Use kaiju_pages_from_code to draw the screens of the component "Corners" in the project "OLED corners" from the .qml files of ${from}. Run it with dry_run first and tell me what it will add.`;

test('with the setting off the Design tab offers nothing new, empty or with pages', async (t) => {
  const empty = await design(t, { on: false });
  assert.ok(!empty.box.textContent.includes('Draw from your code'));
  const used = await design(t, { on: false, pages: 1 });
  await used.press('Page ▾');
  assert.ok(used.button('Delete page'));
  assert.ok(!used.box.textContent.includes('Draw from your code'));
});

test('the empty Design tab opens a panel that names the component, the project and the repository link', async (t) => {
  clipboard.refuse = false; clipboard.copied.length = 0;
  const ui = await design(t, { repo: 'https://github.com/me/corners' });
  await ui.press('Draw from your code');
  const panel = ui.dialog('Draw from your code');
  assert.ok(panel, 'the panel did not open');
  assert.ok(panel.textContent.includes('Paste this into Claude Code on the computer that has the code.'));
  assert.ok(panel.textContent.includes(request('https://github.com/me/corners')));
  await ui.press('Copy');
  assert.deepEqual(clipboard.copied, [request('https://github.com/me/corners')]);
});

test('the Page menu has the same item, and without a repository link the text says its code folder', async (t) => {
  const ui = await design(t, { pages: 1 });
  assert.ok(!ui.button('Draw from your code'), 'only inside the menu');
  await ui.press('Page ▾');
  await ui.press('Draw from your code');
  assert.ok(!ui.button('Delete page'), 'the menu closed');
  assert.ok(ui.dialog('Draw from your code')!.textContent.includes(request('its code folder')));
});

test('a refused clipboard shows the text to copy by hand', async (t) => {
  clipboard.refuse = true; t.after(() => { clipboard.refuse = false; });
  const ui = await design(t);
  await ui.press('Draw from your code');
  await ui.press('Copy');
  const byHand = ui.dialog('Copy by hand');
  assert.ok(byHand);
  assert.equal(props(byHand.all().find((n: any) => n.nodeName === 'TEXTAREA')).value, request('its code folder'));
});

test('Escape closes the panel and gives the keyboard back to the button that opened it', async (t) => {
  const ui = await design(t, { pages: 1 });
  const opener = await ui.press('Page ▾');
  await ui.press('Draw from your code');
  const panel = ui.dialog('Draw from your code')!;
  assert.equal(doc.activeElement, panel);
  await act(async () => props(panel).onKeyDown({ key: 'Escape', nativeEvent: {}, stopPropagation() {} }));
  assert.equal(ui.dialog('Draw from your code'), undefined);
  assert.equal(doc.activeElement, opener);
});

test('the new buttons are at least 44px', async (t) => {
  const tall = (n: any) => assert.match(props(n).className, /\bmin-h-11\b/);
  const empty = await design(t);
  tall(empty.button('Draw from your code'));
  await empty.press('Draw from your code');
  tall(empty.button('Close'));
  // The Copy button holds both words, "Copy" and "Copied".
  tall(empty.dialog('Draw from your code')!.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent.startsWith('Copy')));
  const used = await design(t, { pages: 1 });
  await used.press('Page ▾');
  tall(used.button('Draw from your code'));
});
