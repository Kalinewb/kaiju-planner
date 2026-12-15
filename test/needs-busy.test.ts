// While Approve or No is running on "Needs you", another tap must not send the same thing again.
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

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);

type Held = { what: string; answer: (how?: 'fails') => void };

/**
 * Draws "Needs you" with three draft components, "Shed", "Pond" and "Gate".
 * Every approve and delete waits in `held` until the test answers it, and so does the list while `holdList` is on.
 */
async function screen(t: TestContext) {
  // Messages close themselves after some seconds; the test must not wait for that.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createRoot } = await import('react-dom/client');
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const part = (name: string) => store.create({ kind: 'part', project_id: project.id, data: { name } });
  const shed = part('Shed'); const pond = part('Pond'); part('Gate');
  const server = { sent: [] as string[], held: [] as Held[], holdList: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    const method = init?.method ?? 'GET';
    const wait = (what: string) => new Promise<'fails' | undefined>((answer) => { server.held.push({ what, answer }); });
    const broken = () => new Response('{"error":"Something went wrong."}', { status: 500 });
    if (path.endsWith('/attention')) {
      if (server.holdList && await wait('list') === 'fails') return broken();
      return new Response(JSON.stringify(store.attention(project.id)));
    }
    if (method === 'GET') return new Response('[]');
    server.sent.push(`${method} ${path}`);
    if (await wait(method) === 'fails') return broken();
    try {
      if (path.endsWith('/approve-many')) return new Response(JSON.stringify(store.approveMany(project.id, JSON.parse(String(init!.body)).ids)));
      return new Response(JSON.stringify({ ok: true, trash_id: store.remove(path.split('/').at(-1)!, false) }));
    } catch (x) { return new Response(JSON.stringify({ error: (x as Error).message }), { status: (x as { status?: number }).status ?? 500 }); }
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = () => act(async () => new Promise<void>((done) => { setImmediate(done); }));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const button = (name: string): any => {
    const found = all().find((n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
    assert.ok(found, `no button "${name}" on screen`);
    return found;
  };
  const off = (name: string) => 'disabled' in button(name).attributes;
  /** As in a browser, pressing a button that is switched off does nothing. */
  const press = async (b: any) => {
    if (!('disabled' in b.attributes)) await act(async () => { props(b).onClick(); });
    await settle();
  };
  const tick = async (title: string) => {
    const input = all().find((n) => n.nodeName === 'INPUT' && n.attributes['aria-label'] === `Select ${title}`);
    await act(async () => { props(input).onChange(); });
  };
  /** Answers the oldest request still waiting. */
  const answer = async (how?: 'fails') => {
    const next = server.held.shift();
    assert.ok(next, 'nothing is waiting for an answer');
    await act(async () => { next.answer(how); });
    await settle();
  };
  return { store, server, shed, pond, button, off, press, tick, answer, settle, props, text: () => box.textContent as string };
}

test('needs busy: while No is running, the row cannot be pressed again and nothing is sent twice', async (t) => {
  const s = await screen(t);
  const no = s.button('Say no to Shed');
  await s.press(no);
  assert.equal(no.textContent, 'Saying no…');
  assert.ok(s.off('Saying no… Shed'));
  assert.ok(s.off('Approve Shed'));
  assert.equal(s.button('Approve Shed').textContent, '✓ Approve');
  // Another row is not held up.
  assert.ok(!s.off('Approve Pond'));
  assert.ok(!s.off('Say no to Pond'));
  await s.press(no);
  await s.press(s.button('Approve Shed'));
  assert.deepEqual(s.server.sent, [`DELETE /api/entities/${s.shed.id}`]);
  await s.answer();
  assert.ok(!s.text().includes('Shed'));
  assert.ok(!s.text().includes('Could not reject'), s.text());
});

test('needs busy: two presses before the screen is drawn again send one request', async (t) => {
  const s = await screen(t);
  const no = s.props(s.button('Say no to Shed'));
  const yes = s.props(s.button('Approve Pond'));
  await act(async () => { no.onClick(); no.onClick(); yes.onClick(); yes.onClick(); });
  await s.settle();
  assert.equal(s.server.sent.length, 2);
  await s.answer();
  await s.answer();
  assert.ok(!s.text().includes('Could not reject'), s.text());
});

test('needs busy: while a row Approve is running, the row cannot be pressed again', async (t) => {
  const s = await screen(t);
  const yes = s.button('Approve Shed');
  await s.press(yes);
  assert.equal(yes.textContent, 'Approving…');
  assert.ok(s.off('Approving… Shed'));
  assert.ok(s.off('Say no to Shed'));
  assert.equal(s.button('Say no to Shed').textContent, '✕ No');
  await s.press(yes);
  await s.press(s.button('Say no to Shed'));
  assert.equal(s.server.sent.length, 1);
  await s.answer();
  assert.ok(!s.text().includes('Shed'));
  assert.ok(s.store.get(s.shed.id).approved);
});

test('needs busy: the buttons for the ticked drafts are off while they include a busy row', async (t) => {
  const s = await screen(t);
  await s.tick('Shed');
  assert.ok(!s.off('Approve selected'));
  await s.press(s.button('Say no to Shed'));
  assert.ok(s.off('Approve selected'));
  assert.ok(s.off('Say no to selected'));
  await s.answer('fails');
  assert.ok(!s.off('Say no to Shed'));
});

for (const [label, confirm, progress, row] of [
  ['Say no to selected', 'Yes, say no to 2', 'Saying no…', 'Say no to'],
  ['Approve selected', 'Yes, approve 2', 'Approving…', 'Approve'],
] as const) {
  test(`needs busy: while "${label}" is running, it and its rows cannot be pressed again`, async (t) => {
    const s = await screen(t);
    await s.tick('Shed');
    await s.tick('Pond');
    const bulk = s.button(label);
    await s.press(bulk);
    await s.press(s.button(confirm));
    assert.equal(bulk.textContent, progress);
    for (const name of [progress, label === 'Approve selected' ? 'Say no to selected' : 'Approve selected', 'Approve Shed', 'Say no to Shed', 'Approve Pond', 'Say no to Pond']) assert.ok(s.off(name), name);
    // The progress words are on the button that was pressed, not on each row.
    assert.equal(s.button(`${row} Shed`).textContent, row === 'Approve' ? '✓ Approve' : '✕ No');
    assert.ok(!s.off('Approve Gate'));
    assert.ok(!s.off('Say no to Gate'));
    const sent = s.server.sent.length;
    await s.press(bulk);
    await s.press(s.button('Approve Shed'));
    await s.press(s.button('Say no to Pond'));
    assert.equal(s.server.sent.length, sent);
    while (s.server.held.length) await s.answer();
    // Saying no sends one request for each draft, approving sends one for all.
    assert.equal(s.server.sent.length, label === 'Approve selected' ? 1 : 2);
    assert.ok(!s.text().includes('Shed') && !s.text().includes('Pond'), s.text());
    assert.ok(!s.text().includes('Could not reject'), s.text());
    assert.ok(!s.text().includes(progress), s.text());
  });

  test(`needs busy: when "${label}" fails, the message is shown and the buttons work again`, async (t) => {
    const s = await screen(t);
    await s.tick('Shed');
    await s.tick('Pond');
    await s.press(s.button(label));
    await s.press(s.button(confirm));
    while (s.server.held.length) await s.answer('fails');
    assert.ok(s.text().includes(label === 'Approve selected' ? 'Something went wrong.' : 'Did not say no to "Shed" and "Pond". Check your connection, then press ✕ No again'), s.text());
    for (const name of ['Approve Shed', 'Say no to Shed', 'Approve Pond', 'Say no to Pond']) assert.ok(!s.off(name), name);
    assert.ok(!s.text().includes(progress));
    // Saying no unticks what was tried; a failed approval keeps the ticks, so it can be pressed again at once.
    if (label === 'Say no to selected') await s.tick('Shed');
    assert.ok(!s.off(label));
  });
}

for (const [name, message] of [['Say no to Shed', 'Did not say no to "Shed". Check your connection, then press ✕ No again'], ['Approve Shed', 'Something went wrong.']] as const) {
  test(`needs busy: when "${name}" fails, the message is shown and the row works again`, async (t) => {
    const s = await screen(t);
    await s.press(s.button(name));
    await s.answer('fails');
    assert.ok(s.text().includes(message), s.text());
    assert.ok(!s.off('Approve Shed'));
    assert.ok(!s.off('Say no to Shed'));
    await s.press(s.button(name));
    assert.equal(s.server.sent.length, 2);
  });
}

test('needs busy: a draft that is not approved can be pressed again at once', async (t) => {
  const s = await screen(t);
  s.server.holdList = true;
  // Deleted somewhere else, so the planner skips it. The old row is still on screen.
  s.store.remove(s.pond.id, false);
  await s.press(s.button('Approve Pond'));
  await s.answer();
  assert.match(s.text(), /Not approved: Pond \(it is not here any more\. Look in the Trash if you want it back\)/);
  assert.ok(!s.off('Approve Pond'));
});

test('needs busy: after the list could not be read, a row that was dealt with still waits for the next try', async (t) => {
  const s = await screen(t);
  s.server.holdList = true;
  await s.press(s.button('Say no to Shed'));
  await s.answer();
  while (s.server.held.length) await s.answer('fails');
  await s.press(s.button('Say no to Pond'));
  await s.answer();
  // Asking again clears the old failure; that alone must not switch the buttons back on.
  assert.ok(s.off('Saying no… Pond'));
});

for (const how of [undefined, 'fails'] as const) {
  test(`needs busy: a row that was dealt with stays off until the list is read again${how ? ', even if that fails' : ''}`, async (t) => {
    const s = await screen(t);
    s.server.holdList = true;
    await s.press(s.button('Say no to Shed'));
    await s.answer();
    // The row is still on screen while the new list is on its way.
    assert.ok(s.off('Saying no… Shed'));
    assert.ok(s.off('Approve Shed'));
    while (s.server.held.length) await s.answer(how);
    if (how) {
      // The old list stays, and its buttons must not be stuck for good.
      assert.ok(!s.off('Say no to Shed'));
      assert.ok(!s.off('Approve Shed'));
    } else assert.ok(!s.text().includes('Shed'));
  });
}
