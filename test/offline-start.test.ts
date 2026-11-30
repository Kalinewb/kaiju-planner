import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, setUnauthorizedHandler } from '../web/src/api.ts';
import { connection, retryWhileLost, startState } from '../web/src/connection.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setUnauthorizedHandler(() => {}); connection.report(true); });

const answer = (status: number, body: string) => { globalThis.fetch = async () => new Response(body, { status }); };
const offline = () => { globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); }; };
const start = () => startState(api.authStatus);
/** Waits for something timers will do, without depending on how fast this computer is. */
const until = async (done: () => boolean) => { for (let i = 0; i < 1000 && !done(); i++) await sleep(2); };

test('offline start: the planner saying you are logged in or out decides the screen', async () => {
  answer(200, '{"loggedIn":true,"passwordSet":true}');
  assert.equal(await start(), 'in');
  answer(200, '{"loggedIn":false,"passwordSet":true}');
  assert.equal(await start(), 'out');
});

test('offline start: an unreachable planner is offline, not logged out', async () => {
  offline();
  assert.equal(await start(), 'offline');
});

test('offline start: an error or a reply that makes no sense is offline', async () => {
  for (const [status, body] of [[502, '<html>Bad Gateway</html>'], [500, '{"error":"Something went wrong on the server."}'], [200, '<html>Wi-Fi sign-in</html>'], [200, ''], [200, '{}']] as const) {
    answer(status, body);
    assert.equal(await start(), 'offline', `${status} ${body}`);
  }
});

test('offline start: a 401 still logs out', async () => {
  answer(401, '{"error":"Please log in."}');
  assert.equal(await start(), 'out');
  let loggedOut = 0; setUnauthorizedHandler(() => { loggedOut++; });
  await assert.rejects(api.overview());
  assert.equal(loggedOut, 1);
});

test('offline start: no answer at all ends on the offline screen instead of loading for ever', async () => {
  assert.equal(await startState(() => new Promise(() => {}), 10), 'offline');
});

test('connection: lost when requests cannot reach the planner, back with the next answer', async () => {
  let changes = 0; const stop = connection.subscribe(() => { changes++; });
  offline();
  await assert.rejects(api.overview());
  await assert.rejects(api.upload(new Blob(['x']), 'a.png'));
  assert.equal(connection.lost(), true);
  assert.equal(changes, 1);
  answer(200, '[]');
  await api.overview();
  assert.equal(connection.lost(), false);
  for (const status of [502, 503, 504, 522]) {
    connection.report(true);
    answer(status, '<html>proxy</html>');
    await assert.rejects(api.overview());
    assert.equal(connection.lost(), true, `${status}`);
  }
  stop();
});

test('connection: a refusal or a server error is still a connection, and a 401 still logs out while lost', async () => {
  for (const [status, body] of [[401, '{"error":"Please log in."}'], [500, '{"error":"x"}'], [503, '{"error":"No password."}'], [500, 'oops']] as const) {
    connection.report(false);
    answer(status, body);
    await assert.rejects(api.overview());
    assert.equal(connection.lost(), false, `${status} ${body}`);
  }
});

test('connection: a reply that did not come from the planner is not a connection', async () => {
  const replies: [number, string][] = [
    ...[502, 503, 504, 520, 522, 524].flatMap((s): [number, string][] => [[s, ''], [s, '{"message":"upstream down"}']]),
    [200, ''], [200, '<html>Wi-Fi sign-in</html>'],
  ];
  for (const [status, body] of replies) {
    for (const call of [() => api.authStatus(), () => api.upload(new Blob(['x']), 'a.png')]) {
      connection.report(true);
      answer(status, body);
      await call().catch(() => {});
      assert.equal(connection.lost(), true, `${status} "${body}" raises the warning`);
      await call().catch(() => {});
      assert.equal(connection.lost(), true, `${status} "${body}" leaves the warning up`);
    }
  }
});

test('connection: keeps asking only while lost, and stops when told', async () => {
  let asked = 0, up = false;
  const stop = retryWhileLost(async () => { asked++; if (up) connection.report(true); else throw new Error('down'); }, 2);
  await sleep(20);
  assert.equal(asked, 0, 'nothing to ask while connected');
  connection.report(false);
  await until(() => asked >= 2);
  assert.ok(asked >= 2, `asked ${asked} times`);
  up = true;
  await until(() => !connection.lost());
  assert.equal(connection.lost(), false);
  const after = asked;
  await sleep(20);
  assert.equal(asked, after);
  stop();
  connection.report(false);
  await sleep(20);
  assert.equal(asked, after);
});

test('connection: a question that never gets an answer does not stop the retries', async () => {
  let asked = 0;
  connection.report(false);
  const stop = retryWhileLost(() => { asked++; return new Promise(() => {}); }, 2, 5);
  await until(() => asked >= 2);
  stop();
  assert.ok(asked >= 2, `asked ${asked} times`);
});

test('offline screen: the app shows it with a plain message and a finger-sized button, and the banner during use', () => {
  const app = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
  assert.match(app, /state === 'offline'\) return <Offline onRetry=\{check\}/);
  assert.match(app, />Can't reach your planner</);
  assert.match(app, /<Button[^\n]*min-h-11[^\n]*'Try again'/);
  assert.match(app, /<OfflineBanner \/>/);
});
