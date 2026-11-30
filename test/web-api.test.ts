import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError, mutations, setUnauthorizedHandler } from '../web/src/api.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setUnauthorizedHandler(() => {}); });

const answer = (status: number, body: string) => { globalThis.fetch = async () => new Response(body, { status }); };
const offline = () => { globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); }; };
const page = '<html><body><h1>502 Bad Gateway</h1></body></html>';
const upload = () => api.upload(new Blob(['x']), 'shot.png');

/** The call must fail with an ApiError that a person can read. */
async function plainError(call: () => Promise<unknown>, status: number, says: RegExp): Promise<ApiError> {
  let caught: unknown;
  await assert.rejects(call, (e) => { caught = e; return true; });
  assert.ok(caught instanceof ApiError, `expected an ApiError, got ${caught}`);
  assert.equal(caught.status, status);
  assert.match(caught.message, says);
  assert.match(caught.message, /try again/i);
  for (const raw of ['fetch', 'JSON', 'token', 'Unexpected', 'Request failed']) assert.ok(!caught.message.includes(raw), `"${caught.message}" contains "${raw}"`);
  return caught;
}

const unreachable = /Can't reach your planner/;
const garbled = /did not answer properly/;

test('web api: a planner that cannot be reached is explained in plain words', async () => {
  offline();
  await plainError(() => api.overview(), 0, unreachable);
  await plainError(() => api.create({ kind: 'project' }), 0, unreachable);
  await plainError(upload, 0, unreachable);
});

test('web api: a connection that drops during the reply counts as unreachable', async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({ start(c) { c.error(new TypeError('network error')); } }));
  await plainError(() => api.overview(), 0, unreachable);
  await plainError(upload, 0, unreachable);
});

test('web api: a reply that is not JSON keeps its status and says to try again', async () => {
  answer(502, page);
  await plainError(() => api.overview(), 502, garbled);
  await plainError(upload, 502, garbled);
  answer(200, page);
  await plainError(() => api.overview(), 200, garbled);
  await plainError(upload, 200, garbled);
});

test('web api: an error reply with nothing to show gets a plain message', async () => {
  for (const body of ['', '{}', '{"error":{"code":500}}']) {
    answer(500, body);
    await plainError(() => api.overview(), 500, garbled);
    await plainError(upload, 500, garbled);
  }
  answer(200, '');
  await plainError(upload, 200, garbled);
});

test("web api: the server's own error words and details are passed on", async () => {
  answer(409, '{"error":"Something still uses this.","references":[1]}');
  for (const call of [() => api.remove('a'), upload]) {
    await assert.rejects(call, (e: unknown) => e instanceof ApiError && e.status === 409 && e.message === 'Something still uses this.' && e.body.references.length === 1);
  }
});

test('web api: successful replies resolve to the parsed body, and only changes refresh the lists', async () => {
  const before = mutations.n;
  answer(200, '[{"id":"a"}]');
  assert.deepEqual(await api.overview(), [{ id: 'a' }]);
  assert.equal(mutations.n, before);
  answer(200, '{"id":"a"}');
  assert.deepEqual(await api.create({ kind: 'project' }), { id: 'a' });
  assert.equal(mutations.n, before + 1);
  assert.deepEqual(await upload(), { id: 'a' });
});

test('web api: an expired login still sends you to the login screen, except on the login calls', async () => {
  let calls = 0; setUnauthorizedHandler(() => { calls++; });
  answer(401, '{"error":"Please log in."}');
  await assert.rejects(api.overview(), /Please log in/);
  await assert.rejects(api.login('nope'), ApiError);
  assert.equal(calls, 1);
});

test('web api: a file name a header cannot carry still uploads', async () => {
  let sent = '';
  globalThis.fetch = async (_url, init) => { sent = new Headers(init?.headers).get('x-filename') ?? ''; return new Response('{"id":"a","url":"/api/files/a"}'); };
  await api.upload(new Blob(['x']), 'Screenshot at 9.41 AM 📷 café.png');
  assert.equal(sent, 'Screenshot at 9.41_AM __ café.png');
});
