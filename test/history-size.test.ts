import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const activityFile: string = '../web/src/recent-activity.tsx';
const { ownerHistory } = await import(activityFile);

/** A planner with several 100,000-character documents, each created and then edited. */
async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const pid = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
  for (let i = 0; i < 4; i++) {
    const doc = store.create({ kind: 'doc', project_id: pid, data: { name: `Notes ${i}`, body: 'a'.repeat(100_000) } });
    store.update(doc.id, { data: { body: 'b'.repeat(100_000) } });
  }
  assert.ok(store.history(pid).some((h: any) => h.action === 'edited' && JSON.stringify(h.before).length > 100_000), 'the edits are in the history');
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const send = async (path: string, hdr: Record<string, string>, method = 'GET', body?: unknown) => {
    const res = await app.request(path, { method, headers: { ...headers, ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, size: Buffer.byteLength(text), json: JSON.parse(text) };
  };
  return { pid, get: (path: string) => send(path, { cookie }), send, cookie };
}

const routes = (pid: string) => ['/api/history', `/api/projects/${pid}/history`, `/api/projects/${pid}/summary`, '/api/overview'];
/** The history entries inside any of the four answers. */
const rowsOf = (json: any): any[] => Array.isArray(json) ? json.flatMap((x) => (x.summary?.recent ? x.summary.recent : [x])) : json.recent;
/** The same answer with `before` and `after` taken off every history entry. */
function stripped(json: any) {
  const copy = structuredClone(json);
  for (const r of rowsOf(copy)) { delete r.before; delete r.after; }
  return copy;
}

test('history size: changes=0 leaves out before and after, keeps everything else and stays small', async () => {
  const { pid, get } = await planner();
  for (const path of [...routes(pid), '/api/history?offset=0', `/api/projects/${pid}/history?offset=2`]) {
    const full = await get(path);
    const lean = await get(`${path}${path.includes('?') ? '&' : '?'}changes=0`);
    assert.equal(lean.status, 200, path);
    assert.ok(rowsOf(full.json).length > 0, path);
    assert.ok(rowsOf(full.json).every((r) => 'before' in r && 'after' in r), `${path}: complete without the parameter`);
    assert.ok(rowsOf(full.json).some((r) => JSON.stringify(r.after).length > 100_000), `${path}: the record text is there`);
    assert.ok(rowsOf(lean.json).every((r) => !('before' in r) && !('after' in r)), path);
    assert.deepEqual(lean.json, stripped(full.json), path);
    assert.ok(lean.size < 100_000, `${path}: ${lean.size} bytes`);
    assert.ok(full.size > 100_000, path);
  }
});

test('history size: the web app asks for history, summary, overview and Recent activity without the copies', async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => { asked.push(String(url)); return new Response('[]', { status: 200 }); });
  await api.history('p1');
  await api.summary('p1');
  await api.overview();
  await ownerHistory('p1', 8);
  await ownerHistory(null, 8);
  assert.deepEqual(asked, [
    '/api/projects/p1/history?changes=0', '/api/projects/p1/summary?changes=0', '/api/overview?changes=0',
    '/api/projects/p1/history?offset=0&changes=0', '/api/history?offset=0&changes=0',
  ]);
});

test('history size: a drafts token gets the same access with and without changes=0', async () => {
  const { pid, send, cookie } = await planner();
  const made = await send('/api/tokens', { cookie }, 'POST', { name: 'laptop', scope: 'drafts' });
  const bearer = { authorization: `Bearer ${made.json.token}` };
  for (const path of routes(pid)) {
    const full = await send(path, bearer);
    const lean = await send(`${path}?changes=0`, bearer);
    assert.equal(full.status, 200, path);
    assert.equal(lean.status, full.status, path);
    assert.deepEqual(lean.json, stripped(full.json), path);
    assert.equal((await send(`${path}?changes=0`, {})).status, 401, path);
  }
});
