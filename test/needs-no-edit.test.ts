// No on "Needs you" for something edited after it was approved turns down only the edit (K-449): the record keeps its
// approved text and its status, it is never rejected or put in the Trash, and the turned-down text stays recoverable.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store, TURNED_DOWN } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { sayNoWords, undoProblem } from '../shared/needsPage.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, {
  scrollIntoView() {},
  contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); },
});
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const needsFile: string = '../web/src/needs.tsx';
const { NeedsYou } = await import(needsFile);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost } = await import(toastFile);
const turnedDownFile: string = '../web/src/turned-down.tsx';
const { TurnedDownEdits, turnedDownText } = await import(turnedDownFile);

const PW = 'correct horse battery';

/**
 * A planner with, in project "Garden": the feature "Dark mode" (approved, In development, then edited), the component
 * "Shed" (approved, then edited), and two never approved: the feature "Night sky" and the component "Pond".
 */
async function planner() {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const call = async (m: string, p: string, h: Record<string, string> = {}, b?: unknown) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', ...from, ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: PW }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, { cookie }, b);
  const token = async (scope: string) => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, { authorization: `Bearer ${t.token}` }, b);
  };

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Dark mode', description: 'A dark look for the evening.' } });
  store.approve(feature.id);
  store.setStatus(feature.id, 'In development');
  store.update(feature.id, { data: { description: 'Everything black, all day.' } });
  const part = store.create({ kind: 'part', project_id: project.id, data: { name: 'Shed', description: 'Where the tools are.' } });
  store.approve(part.id);
  store.update(part.id, { data: { name: 'Big shed', description: 'Tools, bikes and the mower.' } });
  const fresh = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Night sky' } });
  const pond = store.create({ kind: 'part', project_id: project.id, data: { name: 'Pond' } });
  return { store, app, cookie, from, owner, token, project, feature: store.get(feature.id), part: store.get(part.id), fresh, pond };
}

const historyOf = (store: Store, id: string): any[] => store.history(null, 1000).filter((h: any) => h.entity_id === id);
/** The rows of Needs you waiting for approval, with `edited`. */
const draftRows = (store: Store, pid: string) => store.attention(pid).drafts as { id: string; why: string; edited?: boolean }[];
/** The history entry of the turned-down edit (entries written in the same millisecond have no fixed order). */
const turnedDownEntry = (store: Store, id: string) => historyOf(store, id).find((h: any) => h.summary.startsWith(TURNED_DOWN));

// ---------- the server ----------

test('no edit: Needs you marks the rows edited since they were approved, and only those', async () => {
  const p = await planner();
  const drafts = draftRows(p.store, p.project.id);
  const row = (id: string) => drafts.find((d) => d.id === id)!;
  assert.equal(row(p.feature.id).why, 'Edited since it was approved');
  assert.equal(row(p.feature.id).edited, true);
  assert.equal(row(p.part.id).edited, true);
  assert.equal(row(p.fresh.id).edited, false);
  assert.equal(row(p.pond.id).edited, false);
});

test('no edit: a feature in development goes back to its approved text, keeps its status, and the history holds the turned-down text', async () => {
  const p = await planner();
  const before = p.store.get(p.feature.id);
  const revisions = p.store.revisions(p.feature.id);
  const r = await p.owner('POST', `/api/entities/${p.feature.id}/turn-down-edit`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = p.store.get(p.feature.id);
  assert.equal(after.status, 'In development');
  assert.deepEqual(after.data, before.approved);
  assert.deepEqual(after.approved, before.approved);
  assert.equal(after.approved_at, before.approved_at);
  assert.deepEqual(p.store.revisions(p.feature.id), revisions);
  assert.equal(p.store.trash().length, 0);
  assert.deepEqual(r.json.turned_down, before.data);
  assert.deepEqual(r.json.entity.data, before.approved);
  // It no longer waits on Needs you.
  assert.ok(!p.store.attention(p.project.id).drafts.some((d) => d.id === p.feature.id));
  // The history entry holds the whole turned-down text and says what happened in plain words.
  const entry = turnedDownEntry(p.store, p.feature.id);
  assert.equal(entry.action, 'edited');
  assert.ok(entry.summary.startsWith(`${TURNED_DOWN} feature "Dark mode": Description.`), entry.summary);
  assert.match(entry.summary, /The approved version is back, and the turned-down text is kept on its page\./);
  assert.deepEqual(entry.before, before.data);
  assert.deepEqual(entry.after, before.approved);
  // And its page can show it again, afterwards, to anyone who may read.
  const kept = await p.owner('GET', `/api/entities/${p.feature.id}/turned-down`);
  assert.equal(kept.status, 200);
  assert.equal(kept.json.length, 1);
  assert.equal(kept.json[0].data.description, 'Everything black, all day.');
  assert.equal(kept.json[0].actor, 'You');
});

test('no edit: an approved component goes back to its approved name and text, and is not put in the Trash', async () => {
  const p = await planner();
  const r = await p.owner('POST', `/api/entities/${p.part.id}/turn-down-edit`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = p.store.get(p.part.id);
  assert.equal(after.title, 'Shed');
  assert.equal(after.data.description, 'Where the tools are.');
  assert.equal(after.status, p.part.status);
  assert.equal(p.store.trash().length, 0);
  assert.deepEqual(p.store.turnedDown(p.part.id).map((x) => x.data.name), ['Big shed']);
});

test('no edit: something never approved, or not edited since, is refused in plain words and left as it was', async () => {
  const p = await planner();
  const never = await p.owner('POST', `/api/entities/${p.fresh.id}/turn-down-edit`);
  assert.equal(never.status, 409);
  assert.equal(never.json.error, 'This has never been approved, so there is no approved version to go back to. Nothing was changed.');
  await p.owner('POST', `/api/entities/${p.part.id}/turn-down-edit`);
  const again = await p.owner('POST', `/api/entities/${p.part.id}/turn-down-edit`);
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'Nothing was changed since it was approved, so there is no edit to turn down.');
  assert.equal(p.store.turnedDown(p.part.id).length, 1);
});

test('no edit: a failure while saving leaves the record exactly as it was, with no history entry', async () => {
  const p = await planner();
  const before = p.store.get(p.feature.id);
  const entries = historyOf(p.store, p.feature.id).length;
  const realLog = p.store.log;
  p.store.log = () => { throw new Error('disk full'); };
  try { assert.throws(() => p.store.turnDownEdit(p.feature.id), /disk full/); } finally { p.store.log = realLog; }
  assert.deepEqual(p.store.get(p.feature.id), before);
  assert.equal(historyOf(p.store, p.feature.id).length, entries);
});

test('no edit: an approved version that points to something removed since keeps the edit and says why', async () => {
  const p = await planner();
  const home = p.store.create({ kind: 'part', project_id: p.project.id, data: { name: 'House' } });
  const lamp = p.store.create({ kind: 'feature', project_id: p.project.id, data: { name: 'Lamp', part_id: home.id } });
  p.store.approve(lamp.id);
  p.store.update(lamp.id, { data: { part_id: '' } });
  p.store.remove(home.id, true);
  const before = p.store.get(lamp.id);
  const r = await p.owner('POST', `/api/entities/${lamp.id}/turn-down-edit`);
  assert.equal(r.status, 409);
  assert.match(r.json.error, /^The approved version points to something that is no longer in this project, so the edit was kept\./);
  assert.deepEqual(p.store.get(lamp.id), before);
});

test('no edit: an approved place that is now inside the component keeps the edit and says why', async () => {
  const p = await planner();
  const b = p.store.create({ kind: 'part', project_id: p.project.id, data: { name: 'B' } });
  const a = p.store.create({ kind: 'part', project_id: p.project.id, data: { name: 'A', parent_id: b.id } });
  p.store.approve(a.id);
  p.store.update(a.id, { data: { parent_id: '' } });
  p.store.update(b.id, { data: { parent_id: a.id } });
  const before = { a: p.store.get(a.id), b: p.store.get(b.id) };
  const r = await p.owner('POST', `/api/entities/${a.id}/turn-down-edit`);
  assert.equal(r.status, 409, JSON.stringify(r.json));
  assert.equal(r.json.error, 'The approved version puts this component inside something it now contains, so the edit was kept. Move it first, then try again.');
  assert.deepEqual(p.store.get(a.id), before.a);
  assert.deepEqual(p.store.get(b.id), before.b);
  assert.equal(p.store.turnedDown(a.id).length, 0);
});

test('no edit: only the owner, or an admin or full token, may turn down an edit; drafts and manager tokens change nothing', async () => {
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const p = await planner();
    const as = await p.token(scope);
    const before = p.store.get(p.feature.id);
    const r = await as('POST', `/api/entities/${p.feature.id}/turn-down-edit`);
    if (scope === 'drafts' || scope === 'manager') {
      assert.equal(r.status, 403, scope);
      assert.equal(r.json.needs_scope, 'admin', scope);
      assert.deepEqual(p.store.get(p.feature.id), before, scope);
      assert.equal(p.store.turnedDown(p.feature.id).length, 0, scope);
    } else {
      assert.equal(r.status, 200, scope);
      assert.equal(p.store.get(p.feature.id).status, 'In development', scope);
      assert.deepEqual(p.store.get(p.feature.id).data, before.approved, scope);
      const entry = turnedDownEntry(p.store, p.feature.id);
      assert.equal(entry.actor, 'Claude Code', scope);
      assert.equal(entry.via, `${scope} bot (${scope} token)`, scope);
    }
    // Reading what was turned down is reading, which every token may do.
    assert.equal((await as('GET', `/api/entities/${p.feature.id}/turned-down`)).status, 200, scope);
  }
});

// ---------- the words ----------

test('no edit: the question before saying no says what happens to each kind of item ticked', () => {
  const fresh = { kind: 'feature' }; const edit = { kind: 'feature', edited: true };
  assert.equal(sayNoWords([fresh, { kind: 'part' }]), 'Features are marked Rejected and kept, so you can see later that you said no. Everything else goes to the Trash. You get an Undo right after, and the Trash can restore it later.');
  assert.equal(sayNoWords([edit]), 'Only the edit is turned down: the approved version comes back, the status stays the same, and the turned-down text is kept on its page. You get an Undo right after.');
  assert.equal(sayNoWords([edit, { kind: 'part', edited: true }]), 'Only the edits are turned down: the approved version comes back, the status stays the same, and the turned-down text is kept on their pages. You get an Undo right after.');
  assert.equal(sayNoWords([edit, fresh]), 'For the 1 edited since it was approved, only the edit is turned down: the approved version comes back, the status stays the same, and the turned-down text is kept on its page. Of the others, features are marked Rejected and kept, so you can see later that you said no. Everything else goes to the Trash. You get an Undo right after, and the Trash can restore it later.');
});

test('no edit: when Undo cannot put a turned-down edit back, the message says where its text is', () => {
  assert.equal(undoProblem([], [], ['Dark mode']), 'Could not bring back “Dark mode”. Check your connection, then open it and copy the text back from “Edits you turned down”.');
  assert.equal(undoProblem(['Pond'], [], ['Dark mode']), 'Could not bring back “Pond” and “Dark mode”. Check your connection, then restore “Pond” from the Trash, and open “Dark mode” and copy the text back from “Edits you turned down”.');
  // Unchanged for the two kinds there were before.
  assert.equal(undoProblem(['X'], []), 'Could not bring back “X”. Check your connection, then restore it from the Trash.');
});

test('no edit: a turned-down edit is shown as labelled text, without empty fields', () => {
  assert.equal(turnedDownText('feature', { name: 'Dark mode', description: 'All black.', notes: '' }), 'Feature name: Dark mode\n\nDescription: All black.');
});

// ---------- on screen ----------

/** Draws Needs you, and the messages with their Undo, over the real planner, logged in as the owner. */
async function screen(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => p.app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...p.from, cookie: p.cookie } })) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box: any = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const settle = async () => { for (let i = 0; i < 20; i++) await act(async () => new Promise<void>((done) => { setImmediate(done); })); };
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ToastHost),
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: p.project } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))))));
  await settle();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const button = (name: string): any => {
    const found = all().find((n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name);
    assert.ok(found, `no button "${name}" on screen: ${box.textContent}`);
    return found;
  };
  const press = async (name: string) => { await act(async () => { props(button(name)).onClick(); }); await settle(); };
  const tick = async (title: string) => {
    const input = all().find((n) => n.nodeName === 'INPUT' && n.attributes['aria-label'] === `Select ${title}`);
    await act(async () => { props(input).onChange(); }); await settle();
  };
  const dialog = () => all().find((n) => n.attributes.role === 'dialog');
  return { ...p, box, press, tick, dialog, byId: (id: string) => all().find((n) => n.attributes.id === id), button, text: () => box.textContent as string };
}

test('no edit on screen: the line under No says what it does to an edited row, and the button points at it', async (t) => {
  const s = await screen(t);
  const no = s.button('Say no to Dark mode');
  const help = s.byId(no.attributes['aria-describedby']).textContent;
  // The features group holds one never approved and one edited, so both are said.
  assert.match(help, /Mark it Rejected \(kept so you remember\)\. Undo is offered\. If it was edited after you approved it: Turn down only the edit\. The approved version comes back, the status stays the same, and the turned-down text is kept on its page\. Undo is offered\./);
});

test('no edit on screen: No on an edited feature turns down the edit, and Undo puts the edit back', async (t) => {
  const s = await screen(t);
  const before = s.store.get(s.feature.id);
  await s.press('Say no to Dark mode');
  let now = s.store.get(s.feature.id);
  assert.equal(now.status, 'In development');
  assert.deepEqual(now.data, before.approved);
  assert.ok(s.text().includes('Turned down the edit to “Dark mode”. The approved version is back.'), s.text());
  assert.ok(!s.text().includes('Could not reject'), s.text());
  await s.press('Undo');
  now = s.store.get(s.feature.id);
  assert.deepEqual(now.data, before.data);
  assert.equal(now.status, 'In development');
  assert.deepEqual(now.approved, before.approved);
  assert.ok(s.text().includes('Brought back “Dark mode”.'), s.text());
  // Waiting for approval again, as before the No.
  assert.ok(draftRows(s.store, s.project.id).some((d) => d.id === s.feature.id && d.edited));
});

test('no edit on screen: Undo never writes over a change made after the No, and says where the text is', async (t) => {
  const s = await screen(t);
  await s.press('Say no to Big shed');
  s.store.update(s.part.id, { data: { description: 'Changed somewhere else.' } });
  await s.press('Undo');
  assert.equal(s.store.get(s.part.id).data.description, 'Changed somewhere else.');
  assert.ok(s.text().includes('Could not bring back “Big shed”. Check your connection, then open it and copy the text back from “Edits you turned down”.'), s.text());
  // The text is still there to copy.
  assert.equal(s.store.turnedDown(s.part.id)[0].data.description, 'Tools, bikes and the mower.');
});

test('no edit on screen: Say no to selected turns down the edits and treats the never approved as before', async (t) => {
  const s = await screen(t);
  const before = { feature: s.store.get(s.feature.id), part: s.store.get(s.part.id) };
  for (const title of ['Dark mode', 'Big shed', 'Night sky', 'Pond']) await s.tick(title);
  await s.press('Say no to selected');
  const words = s.dialog().textContent;
  assert.ok(words.includes('For the 2 edited since they were approved, only the edits are turned down: the approved version comes back, the status stays the same, and the turned-down text is kept on their pages. Of the others, features are marked Rejected'), words);
  await s.press('Yes, say no to 4');
  assert.equal(s.store.get(s.feature.id).status, 'In development');
  assert.deepEqual(s.store.get(s.feature.id).data, before.feature.approved);
  assert.equal(s.store.get(s.part.id).title, 'Shed');
  assert.equal(s.store.get(s.fresh.id).status, 'Rejected');
  assert.deepEqual(s.store.trash().map((x) => x.title), ['Pond']);
  assert.ok(s.text().includes('Said no to 4 items'), s.text());
  await s.press('Undo');
  assert.deepEqual(s.store.get(s.feature.id).data, before.feature.data);
  assert.equal(s.store.get(s.part.id).title, 'Big shed');
  assert.equal(s.store.get(s.fresh.id).status, s.fresh.status);
  assert.equal(s.store.trash().length, 0);
  assert.ok(s.text().includes('Brought back 4 items'), s.text());
});

test('no edit on screen: the record page lists the edits turned down, with their text', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await planner();
  p.store.turnDownEdit(p.feature.id);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => p.app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...p.from, cookie: p.cookie } })) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const box: any = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(TurnedDownEdits, { entity: p.store.get(p.feature.id) })));
  for (let i = 0; i < 20; i++) await act(async () => new Promise<void>((done) => { setImmediate(done); }));
  assert.ok(box.textContent.includes('Edits you turned down'), box.textContent);
  assert.ok(box.textContent.includes('Description: Everything black, all day.'), box.textContent);
  // A record without any shows nothing at all.
  await act(async () => root.render(createElement(TurnedDownEdits, { entity: p.store.get(p.part.id) })));
  for (let i = 0; i < 20; i++) await act(async () => new Promise<void>((done) => { setImmediate(done); }));
  assert.equal(box.textContent, '');
});
