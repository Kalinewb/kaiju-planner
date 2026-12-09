import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { importDone, importFailed } from '../web/src/import-message.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Points the web app's requests at a real, logged-in server. */
async function server() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  // A browser also says how long the body is, which is what the size limit reads first.
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), 'content-length': String(Buffer.byteLength(String(init?.body ?? ''))), ...from, cookie } });
  return store;
}

/** Does what Settings does with a chosen file, and returns what it would show. */
async function importText(text: string): Promise<string> {
  try { await api.importFile(JSON.parse(text)); } catch (e) { return importFailed(e); }
  assert.fail('the import should have failed');
}

const PICK = "Choose a file made with 'Export everything', then try again.";

test('import message: a file that is not JSON is explained without the parser error', async () => {
  await server();
  for (const text of ['hello', '', '{"format":', '<html></html>'])
    assert.equal(await importText(text), `Could not import the file. It is not a Kaiju export. ${PICK}`);
});

test('import message: a JSON file that is not a Kaiju export keeps the plain server words', async () => {
  const store = await server();
  for (const text of ['{"nonsense":true}', '[1,2]', 'null', '"text"'])
    assert.equal(await importText(text), `Could not import the file. This is not a Kaiju Planner export file. ${PICK}`);
  assert.equal(store.list({ kind: 'project' }).length, 0);
});

test('import message: a server message without a full stop does not run into the next step', async () => {
  const store = await server();
  const p = store.create({ kind: 'project', data: { name: 'Demo' } });
  const file = store.export();
  file.entities.push({ ...file.entities[0], id: 'm', kind: 'milestone', project_id: p.id });
  // The planner's words for an unknown kind already say what to do, so no second step is added.
  assert.equal(await importText(JSON.stringify(file)), 'Could not import the file. This file has a kind of record this planner does not know. It may come from a newer Kaiju Planner, so nothing was imported. Update this planner first, then try again.');
  globalThis.fetch = async () => new Response('{"error":"Unknown record type \\"milestone\\" in file"}', { status: 400 });
  assert.equal(await importText('{}'), `Could not import the file. Unknown record type "milestone" in file. ${PICK}`);
});

test("import message: a file over the planner's size limit shows the planner's own words", async () => {
  const store = await server();
  assert.equal(await importText(JSON.stringify('x'.repeat(50 * 1024 * 1024))), 'Could not import the file. This file is over 50 MB, the most your planner can import, so nothing was imported. Ask whoever set up your planner to help you move this data.');
  assert.equal(store.list({ kind: 'project' }).length, 0);
});

test('import message: a server error keeps its words and says what to do', async () => {
  globalThis.fetch = async () => new Response('{"error":"Something went wrong on the server."}', { status: 500 });
  assert.equal(await importText('{}'), 'Could not import the file. Something went wrong on the server. Reload the page, then try again.');
});

test('import message: a proxy that refuses a large file says to have larger uploads allowed', async () => {
  for (const reply of ['<html>413 Request Entity Too Large</html>', '']) {
    globalThis.fetch = async () => new Response(reply, { status: 413 });
    assert.equal(await importText('{}'), "Could not import the file. It is larger than your planner's setup accepts. Ask whoever set up your planner to allow larger uploads, then try again.");
  }
});

test('import message: a message that already says what to do is not given a second step', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await importText('{}'), "Could not import the file. Can't reach your planner right now. Check your connection, then try again.");
  globalThis.fetch = async () => new Response('<html>Bad gateway</html>', { status: 502 });
  assert.equal(await importText('{}'), 'Could not import the file. Your planner did not answer properly. Wait a moment, then try again.');
});

test('import message: a file the browser cannot open is not shown as a raw exception', () => {
  const unreadable = new DOMException('The requested file could not be read', 'NotReadableError');
  assert.equal(importFailed(unreadable), 'Could not import the file. It could not be opened. Check that it is still there, then choose it again.');
});

test('import message: Settings shows these words', () => {
  const page = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('setImp(importFailed(x))'));
  assert.ok(!page.includes('Import failed'));
});

test('import message: the result says 1 project or several, 1 picture or several', () => {
  assert.equal(importDone({ imported: 5, projects: ['A'] }), 'Imported 5 records as 1 new project. Safety copy kept on the server.');
  assert.equal(importDone({ imported: 9, pictures: 1, projects: ['A', 'B'] }), 'Imported 9 records and 1 picture as 2 new projects. Safety copy kept on the server.');
  assert.equal(importDone({ imported: 9, pictures: 3, projects: ['A'] }), 'Imported 9 records and 3 pictures as 1 new project. Safety copy kept on the server.');
});

test('import message: one record is said as 1 record', () => {
  assert.equal(importDone({ imported: 1, projects: ['A'] }), 'Imported 1 record as 1 new project. Safety copy kept on the server.');
  assert.equal(importDone({ imported: 0, projects: [] }), 'Imported 0 records as 0 new projects. Safety copy kept on the server.');
});
