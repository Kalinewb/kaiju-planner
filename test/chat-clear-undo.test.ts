// Clearing a Planning assistant conversation moves it to the Trash as one entry, so Undo or Restore brings it back.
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
import { Auth, ApiTokens, LoginLimiter, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { chatHistory } from '../server/ai.ts';
import type { FetchLike } from '../server/ai.ts';
import { question, failureMessage, trashLabel } from '../web/src/purge-confirm.ts';
import { FakeNode } from './fake-page.ts';

const PW = 'correct horse battery';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const project = (name: string) => store.create({ kind: 'project', data: { name } }).id;
  const say = (pid: string, id: string, role: 'user' | 'assistant', content: string, at: string) =>
    db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)').run(id, pid, role, content, at);
  const pid = project('Garden'); const other = project('Kitchen');
  // Saved out of time order, and two share a time with ids that sort the wrong way round: the order must survive.
  say(pid, 'm3', 'user', 'secret third', '2026-01-02T00:00:00.000Z');
  say(pid, 'z', 'user', 'secret first', '2026-01-01T00:00:00.000Z');
  say(pid, 'a', 'assistant', 'secret second', '2026-01-01T00:00:00.000Z');
  say(other, 'o1', 'user', 'other project', '2026-01-01T00:00:00.000Z');
  const entries = () => store.trash().filter((t) => t.kind === 'chat');
  return { db, store, pid, other, say, entries };
}

test('clearing moves the whole conversation into one trash entry, and restoring gives back the same messages in order', () => {
  const { db, store, pid, other, entries } = setup();
  const before = chatHistory(db, pid);
  assert.deepEqual(before.map((m) => m.content), ['secret first', 'secret second', 'secret third']);
  const trashId = store.clearChat(pid);
  assert.ok(trashId);
  assert.deepEqual(chatHistory(db, pid), []);
  assert.equal(chatHistory(db, other).length, 1, 'another project keeps its conversation');
  assert.equal(entries().length, 1);
  assert.equal(entries()[0].entity_id, pid);
  assert.equal(entries()[0].project_id, pid);
  const back = store.restore(trashId!);
  assert.equal(back.id, pid, 'the restore answers with the project, not with messages');
  assert.deepEqual(chatHistory(db, pid), before);
  assert.equal(entries().length, 0);
  assert.throws(() => store.restore(trashId!), /already restored/);
});

test('an empty conversation makes no trash entry', () => {
  const { store, pid, entries } = setup();
  store.clearChat(pid);
  assert.equal(store.clearChat(pid), null);
  assert.equal(entries().length, 1);
});

test('restoring puts the old messages back in time order beside newer ones', () => {
  const { db, store, pid, say } = setup();
  const before = chatHistory(db, pid);
  const trashId = store.clearChat(pid)!;
  say(pid, 'n1', 'user', 'newer question', '2026-03-01T00:00:00.000Z');
  say(pid, 'n2', 'assistant', 'newer answer', '2026-03-01T00:00:00.001Z');
  store.restore(trashId);
  const after = chatHistory(db, pid);
  assert.deepEqual(after.slice(0, 3), before);
  assert.deepEqual(after.map((m) => m.content), ['secret first', 'secret second', 'secret third', 'newer question', 'newer answer']);
});

test('a failing trash insert leaves the conversation untouched', () => {
  const { db, store, pid, entries } = setup();
  const before = chatHistory(db, pid);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON trash BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => store.clearChat(pid), /boom/);
  assert.deepEqual(chatHistory(db, pid), before);
  db.exec('DROP TRIGGER fail');
  assert.equal(entries().length, 0);

  const trashId = store.clearChat(pid)!;
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON trash BEGIN SELECT RAISE(ABORT, 'boom'); END"); // the last step of a restore
  assert.throws(() => store.restore(trashId), /boom/);
  assert.deepEqual(chatHistory(db, pid), []);
  db.exec('DROP TRIGGER fail');
  store.restore(trashId);
  assert.deepEqual(chatHistory(db, pid), before);
});

test('the trash list and the entry title carry no message text', async () => {
  const { db, store, pid } = setup();
  const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  store.clearChat(pid);
  const [row] = store.trash().filter((t) => t.kind === 'chat');
  assert.equal(row.title, 'Planning assistant conversation, 3 messages');
  for (const scope of TOKEN_SCOPES) {
    const { token } = new ApiTokens(db).create(`${scope} bot`, scope);
    const r = await app.request('/api/trash', { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '192.168.1.5' } });
    assert.equal(r.status, 200, scope);
    const body = await r.text();
    assert.ok(body.includes('Planning assistant conversation'), scope);
    assert.ok(!body.includes('secret'), `${scope}: the trash list showed message text`);
  }
});

test('deleting and restoring the project works with a cleared conversation in the trash, in both orders', () => {
  // Restore the project first, then the conversation.
  {
    const { db, store, pid, say, entries } = setup();
    const before = chatHistory(db, pid);
    const chatId = store.clearChat(pid)!;
    say(pid, 'n1', 'user', 'newer', '2026-03-01T00:00:00.000Z');
    const projectId = store.remove(pid, false);
    assert.equal(entries().length, 1, 'deleting the project leaves the cleared conversation in the trash');
    assert.equal(store.restore(projectId).id, pid);
    assert.deepEqual(chatHistory(db, pid).map((m) => m.content), ['newer']);
    assert.equal(entries().length, 1, 'restoring the project did not touch the conversation entry');
    store.restore(chatId);
    assert.deepEqual(chatHistory(db, pid), [...before, ...chatHistory(db, pid).slice(3)]);
    assert.deepEqual(chatHistory(db, pid).map((m) => m.content), ['secret first', 'secret second', 'secret third', 'newer']);
  }
  // Try the conversation first: it asks for the project, then both come back.
  {
    const { db, store, pid, entries } = setup();
    const before = chatHistory(db, pid);
    const chatId = store.clearChat(pid)!;
    const projectId = store.remove(pid, false);
    assert.throws(() => store.restore(chatId), (e: any) => e.status === 409 && /project "Garden" is in the trash\. Restore it first, then this conversation/.test(e.message));
    assert.equal(entries().length, 1);
    assert.equal(store.restore(projectId).id, pid);
    store.restore(chatId);
    assert.deepEqual(chatHistory(db, pid), before);
    assert.equal(store.trash().length, 0);
  }
  // The project is deleted for good: the conversation says so (not that it waits for itself), and a removed comment on
  // the project is not told to wait for the conversation.
  {
    const { db, store, pid, entries } = setup();
    const comment = store.addComment(pid, 'About the garden');
    const commentId = store.removeComment(comment.id);
    const chatId = store.clearChat(pid)!;
    const projectId = store.remove(pid, false);
    store.purgeTrash(projectId);
    assert.throws(() => store.restore(chatId), /deleted for good/);
    assert.throws(() => store.restore(commentId), (e: any) => e.status === 409 && !/conversation/i.test(e.message));
    assert.equal(entries().length, 1);
    assert.deepEqual(chatHistory(db, pid), []);
  }
});

test('restoring a record whose reference waits for a project does not touch a conversation entry', () => {
  const { db, store, pid, entries } = setup();
  const before = chatHistory(db, pid);
  const chatId = store.clearChat(pid)!;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Beds' } });
  const feature = store.create({ kind: 'feature', project_id: pid, data: { name: 'Water', part_id: part.id } });
  const featureId = store.remove(feature.id, false);
  const partId = store.remove(part.id, false);
  store.restore(featureId); // its component is still in the trash, so the reference waits in that entry
  const chatEntry = db.prepare('SELECT payload FROM trash WHERE id = ?').get(chatId) as { payload: string };
  assert.deepEqual(JSON.parse(chatEntry.payload).affected, []);
  store.restore(partId);
  assert.equal(store.get(feature.id).data.part_id, part.id);
  assert.equal(entries().length, 1);
  store.restore(chatId);
  assert.deepEqual(chatHistory(db, pid), before);
});

test('token levels: drafts and manager cannot clear or read the conversation; manager, admin and full can restore it', async () => {
  const restoredBy: string[] = [];
  for (const scope of TOKEN_SCOPES) {
    const { db, store, pid } = setup();
    const auth = new Auth(db); auth.setPassword(PW);
    const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
    const { token } = new ApiTokens(db).create(`${scope} bot`, scope);
    const call = (method: string, path: string) => app.request(path, { method, headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    const strong = scope === 'admin' || scope === 'full';

    const read = await call('GET', `/api/ai/chat/${pid}`);
    assert.equal(read.status, strong ? 200 : 403, `${scope} reading the chat`);
    if (!strong) assert.ok(!(await read.text()).includes('secret'));

    const cleared = await call('DELETE', `/api/ai/chat/${pid}`);
    assert.equal(cleared.status, strong ? 200 : 403, `${scope} clearing the chat`);
    if (!strong) assert.equal(chatHistory(db, pid).length, 3, `${scope} changed the chat`);

    const chatId = strong ? (await cleared.json() as { trash_id: string }).trash_id : store.clearChat(pid)!;
    const restored = await call('POST', `/api/trash/${chatId}/restore`);
    if (restored.status === 200) {
      restoredBy.push(scope);
      assert.equal(chatHistory(db, pid).length, 3);
      assert.ok(!(await restored.text()).includes('secret'), `${scope}: the restore answer showed message text`);
    } else {
      assert.equal(restored.status, 403, scope);
      assert.equal(chatHistory(db, pid).length, 0);
    }
  }
  assert.deepEqual(restoredBy, ['manager', 'admin', 'full']);
});

test('DELETE /api/ai/chat/:pid still answers ok and adds trash_id, and the history never shows message text', async () => {
  const { db, store, pid } = setup();
  const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const headers = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: PW }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const r = await app.request(`/api/ai/chat/${pid}`, { method: 'DELETE', headers: { ...headers, cookie } });
  const body = await r.json() as { ok: boolean; trash_id: string | null };
  assert.equal(body.ok, true);
  assert.equal(typeof body.trash_id, 'string');
  const again = await (await app.request(`/api/ai/chat/${pid}`, { method: 'DELETE', headers: { ...headers, cookie } })).json() as { ok: boolean; trash_id: string | null };
  assert.deepEqual(again, { ok: true, trash_id: null });
  const r2 = await app.request(`/api/trash/${body.trash_id}/restore`, { method: 'POST', headers: { ...headers, cookie }, body: '{}' });
  assert.equal(r2.status, 200);
  assert.equal(chatHistory(db, pid).length, 3);
  const history = db.prepare('SELECT summary FROM history WHERE project_id = ?').all(pid) as { summary: string }[];
  assert.ok(history.some((h) => h.summary === 'Restored the Planning assistant conversation (3 messages) from the trash'));
  assert.ok(!JSON.stringify(history).includes('secret'));
});

test('the Trash page and its delete-for-good question call it a conversation in plain words', () => {
  assert.equal(trashLabel('chat'), 'Conversation');
  const q = question({ id: 't', kind: 'chat', title: 'Planning assistant conversation, 3 messages' });
  assert.match(q.body, /^This Planning assistant conversation will be deleted for good\. It cannot be restored\./);
  assert.equal(q.confirmLabel, 'Delete for good');
  assert.match(failureMessage({ id: 't', kind: 'chat', title: 'x' }, new Error('x')), /^Could not delete this conversation for good\./);
  const page = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assert.match(page, /Planning assistant conversations you cleared/);
});

// ---------- on screen ----------
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

async function screen(t: TestContext) {
  Object.assign(FakeNode.prototype, { scrollIntoView() {} });
  const page: any = new FakeNode(9, '#document', null);
  page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
  page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
  Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
  const assistantFile: string = '../web/src/assistant.tsx';
  const toastFile: string = '../web/src/toast.tsx';
  const { Assistant } = await import(assistantFile);
  const { ToastHost } = await import(toastFile);
  const { createRoot } = await import('react-dom/client');

  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword(PW);
  let asked = 0;
  const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: `Reply ${++asked}` }] }) });
  const app = createApp({ store, auth, trustProxy: true, fetchImpl });
  const server = { historyFails: false };
  let cookie = '';
  const request = async (url: string, init: RequestInit = {}) => {
    const res = await app.request(url, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', cookie } });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return res;
  };
  await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: PW }) });
  await request('/api/ai/settings', { method: 'POST', body: JSON.stringify({ apiKey: 'sk-ant-test-key-abcdefghij1234', enabled: true }) });
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (server.historyFails && url.startsWith('/api/ai/chat/') && (init?.method ?? 'GET') === 'GET') return new Response('{"error":"Something went wrong."}', { status: 500 });
    return request(url, init);
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => {
    // Close every message, so no countdown keeps the test running.
    for (const b of box.all().filter((n: any) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === 'Dismiss')) await act(async () => { props(b).onClick(); });
    await act(async () => root.unmount()); globalThis.fetch = realFetch;
  });
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 150)));
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Assistant) }))),
    createElement(ToastHost))));
  await settle();

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const buttons = (name: string): any[] => all().filter((n) => n.nodeName === 'BUTTON' && n.textContent === name);
  const press = async (name: string) => {
    const b = buttons(name)[0];
    assert.ok(b, `no button "${name}" on screen`);
    await act(async () => { await props(b).onClick(); });
    await settle();
  };
  const field = () => all().find((n) => n.nodeName === 'TEXTAREA');
  const send = async (text: string) => {
    await act(async () => { props(field()).onChange({ target: { value: text } }); });
    await act(async () => { props(all().find((n) => n.nodeName === 'FORM')).onSubmit({ preventDefault() {} }); });
    await settle();
  };
  const bubbles = (): string[] => all().filter((n) => n.nodeName === 'DIV' && /\bwhitespace-pre-wrap rounded-xl\b/.test(n.attributes.class ?? '')).map((n) => n.textContent);
  return { store, project, server, send, press, buttons, bubbles, text: () => box.textContent as string };
}

for (const historyFails of [false, true]) {
  test(`on screen: the messages show again after Undo${historyFails ? ', also when the history could not be read right after clearing' : ''}`, async (t) => {
    const s = await screen(t);
    await s.send('Add a pond');
    await s.send('Add a shed');
    const before = ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2'];
    assert.deepEqual(s.bubbles(), before);
    await s.press('Clear conversation');
    assert.match(s.text(), /The conversation goes to the Trash, where you can restore it\./);
    s.server.historyFails = historyFails;
    await s.press('Clear');
    assert.deepEqual(s.bubbles(), []);
    assert.match(s.text(), /Conversation moved to the Trash\./);
    s.server.historyFails = false;
    await s.press('Undo');
    assert.match(s.text(), /Conversation restored\./);
    assert.deepEqual(s.bubbles(), before);
    await s.send('Add a gate');
    assert.deepEqual(s.bubbles(), [...before, 'Add a gate', 'Reply 3']);
  });
}

test('on screen: a conversation restored from the Trash shows again, beside a newer one', async (t) => {
  const s = await screen(t);
  await s.send('Add a pond');
  await s.press('Clear conversation');
  await s.press('Clear');
  await s.send('Add a shed');
  assert.deepEqual(s.bubbles(), ['Add a shed', 'Reply 2']);
  const [entry] = s.store.trash().filter((x) => x.kind === 'chat');
  s.store.restore(entry.id);
  await s.send('Add a gate'); // any later read of the history shows what the Trash gave back
  assert.deepEqual(s.bubbles(), ['Add a pond', 'Reply 1', 'Add a shed', 'Reply 2', 'Add a gate', 'Reply 3']);
});
