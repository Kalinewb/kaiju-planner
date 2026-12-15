// "Needs you": a draft that was not approved is named by the title on screen, with a plain sentence and the next step.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode } from './fake-page.ts';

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

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou, skippedReason } = await import(needsFile);

const TRASH = 'it is not here any more. Look in the Trash if you want it back';

/** Draws "Needs you" with "Shed", "Pond" and "Gate" against a real Store. `server.reason` replaces the reason given for "Pond". */
async function screen(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = (name: string) => store.create({ kind: 'part', project_id: project.id, data: { name } });
  const shed = part('Shed'); const pond = part('Pond'); const gate = part('Gate');
  const server = { reason: '' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    if (path.endsWith('/attention')) return new Response(JSON.stringify(store.attention(project.id)));
    if (path.endsWith('/approve-many')) {
      const ids: string[] = JSON.parse(String(init!.body)).ids;
      const r = server.reason
        ? { approved: 0, ids: [], skipped: ids.map((id) => ({ id, title: '?', reason: server.reason })) }
        : store.approveMany(project.id, ids);
      return new Response(JSON.stringify(r));
    }
    return new Response('[]');
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise<void>((done) => setImmediate(done)); t.mock.timers.tick(100); }); };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (name: string, match: (n: any) => boolean) => {
    const found = box.all().find((n: any) => n.nodeType === 1 && match(n));
    assert.ok(found, `no ${name} on screen: ${box.textContent}`);
    return found;
  };
  const press = async (name: string) => {
    const b = find(`button "${name}"`, (n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
    await act(async () => { props(b).onClick(); });
    await settle();
  };
  const tick = (name: string) => act(async () => props(find(`tick ${name}`, (n) => n.attributes['aria-label'] === `Select ${name}`)).onChange());
  return { store, server, shed, pond, gate, press, tick, text: (): string => box.textContent };
}

const plain = (text: string, id: string) => {
  assert.ok(!text.includes('?'), text);
  assert.ok(!text.includes(id), text);
  assert.ok(!/Not approved: not found/.test(text) && !/\(not found\)/.test(text), text);
};

test('needs skipped: the row button names a deleted draft and says to look in the Trash', async (t) => {
  const s = await screen(t);
  s.store.remove(s.pond.id, false);
  await s.press('Approve Pond');
  assert.ok(s.text().includes(`Not approved: Pond (${TRASH})`), s.text());
  plain(s.text(), s.pond.id);
});

test('needs skipped: Approve selected names the deleted draft and still counts the approved ones', async (t) => {
  const s = await screen(t);
  await s.tick('Shed'); await s.tick('Pond'); await s.tick('Gate');
  s.store.remove(s.pond.id, false);
  await s.press('Approve selected');
  await s.press('Yes, approve 3');
  assert.ok(s.text().includes(`Approved 2. Not approved: Pond (${TRASH})`), s.text());
  plain(s.text(), s.pond.id);
  assert.ok(s.store.get(s.shed.id).approved && s.store.get(s.gate.id).approved);
});

const REASONS: [string, RegExp][] = [
  ['not found', /Look in the Trash/],
  ['not in this project', /another project/],
  ['cannot be approved. Notes need no approval. Only features can be approved', /cannot be approved\. Open it/],
  ['has no name', /Open it and give it a name/],
  ['no chosen solution yet. Approve it by hand once you have decided', /Open it, choose one, then approve it/],
  ['something the server never said before', /could not be approved\. Open it to check it, then try again/],
];
for (const [reason, sentence] of REASONS) {
  test(`needs skipped: "${reason}" has its own sentence on both buttons`, async (t) => {
    const s = await screen(t);
    s.server.reason = reason;
    await s.press('Approve Pond');
    assert.match(s.text(), new RegExp(`Not approved: Pond \\(.*${sentence.source}`), s.text());
    assert.ok(!s.text().includes(`(${reason}`), s.text());
    plain(s.text(), s.pond.id);
    await s.tick('Pond');
    await s.press('Approve selected');
    await s.press('Yes, approve 1');
    assert.match(s.text(), new RegExp(`Approved 0\\. Not approved: Pond \\(.*${sentence.source}`), s.text());
    assert.ok(!s.text().includes(`(${reason}`), s.text());
    plain(s.text(), s.pond.id);
  });
}

test('needs skipped: sentences the planner already words for people are kept', () => {
  for (const r of ['was changed somewhere else after it was shown to you. Read the newer text, then press Approve again', 'is marked Rejected. If you want it after all, open the decision and approve it there', 'cannot be approved together with others. Open the brief and approve it there.']) assert.equal(skippedReason(r), r);
});
