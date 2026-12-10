// The HTTPS refusals and the server-fault reply say what to do next, and screens that add their own advice say it once.
import { afterEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { importFailed } from '../web/src/import-message.ts';
import { deleteForGood } from '../web/src/purge-confirm.ts';
import { saveExport } from '../web/src/export-file.ts';

const PW = 'correct horse battery';
const THROWN = 'secret-detail-from-the-thrown-error';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  return { db, store, app };
}

const from = (ip: string) => ({ 'x-forwarded-for': ip, 'x-forwarded-proto': 'http' });
const triesAgain = (text: string) => text.match(/try again/gi)?.length ?? 0;

test('next steps: a login from a public address over plain HTTP says to use https or the home network', async () => {
  const { app } = planner();
  const r = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from('8.8.8.8') }, body: JSON.stringify({ password: PW }) });
  assert.equal(r.status, 403);
  const { error } = await r.json();
  assert.ok(error.startsWith('Login is only allowed over HTTPS when you are not on your home network. '), error);
  assert.ok(error.includes('https://'), error);
});

test('next steps: a token of any power level from a public address over plain HTTP says to use the https address', async () => {
  const { db, app } = planner();
  const tokens = new ApiTokens(db);
  for (const scope of TOKEN_SCOPES) {
    const { token } = tokens.create(scope, scope);
    const r = await app.request('/api/entities', { headers: { authorization: `Bearer ${token}`, ...from('8.8.8.8') } });
    assert.equal(r.status, 403, scope);
    const { error } = await r.json();
    assert.ok(error.startsWith('Tokens are only accepted over HTTPS when you are not on your home network. '), error);
    assert.ok(error.includes('https://'), error);
  }
});

/** A real, logged-in planner behind the web app's requests, with one store method made to fail. */
async function broken(t: TestContext, method: 'purgeTrash' | 'export' | 'import') {
  const { store, app } = planner();
  t.mock.method(console, 'error', () => {});
  t.mock.method(store, method, () => { throw new Error(THROWN); });
  const home = from('192.168.1.5');
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...home }, body: JSON.stringify({ password: PW }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), 'content-length': String(Buffer.byteLength(String(init?.body ?? ''))), ...home, cookie } });
}

test('next steps: a server fault says to check the server log, without the thrown error', async (t) => {
  await broken(t, 'export');
  const r = await fetch('/api/export');
  assert.equal(r.status, 500);
  const text = await r.text();
  const { error } = JSON.parse(text);
  assert.ok(error.startsWith('Something went wrong on the server. '), error);
  assert.ok(error.includes('server log'), error);
  assert.ok(!text.includes(THROWN), text);
  assert.equal(triesAgain(error), 0); // screens add their own retry advice
});

test('next steps: after a server fault the import message asks to try again once', async (t) => {
  const file = new Store(openDb(':memory:'));
  file.create({ kind: 'project', data: { name: 'Demo' } });
  const data = file.export();
  await broken(t, 'import');
  let said = '';
  try { await api.importFile(data); } catch (e) { said = importFailed(e); }
  assert.ok(said.includes('server log'), said);
  assert.equal(triesAgain(said), 1, said);
});

test('next steps: after a server fault the delete-for-good message asks to try again once', async (t) => {
  await broken(t, 'purgeTrash');
  for (const what of [{ id: 't1', kind: 'feature', title: 'Dark mode' }, 'everything'] as const) {
    let said = '';
    const flow = deleteForGood({ ask: () => {}, fail: (m) => { said = m; }, reload: () => {} });
    flow.ask(what);
    await flow.confirm();
    assert.ok(said.includes('server log'), said);
    assert.equal(triesAgain(said), 1, said);
  }
});

test('next steps: after a server fault the export message asks to try again once', async (t) => {
  await broken(t, 'export');
  const r = await saveExport({ fetchFile: api.exportFile, save: () => assert.fail('nothing should be saved') });
  assert.ok('message' in r && r.message.includes('server log'), JSON.stringify(r));
  assert.equal(triesAgain(r.message), 1, r.message);
});
