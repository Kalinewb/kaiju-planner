// The cross-site check lets the app's own saves through (Origin host = Host), blocks other sites, and, behind a
// trusted proxy, compares the Origin with x-forwarded-host instead of Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PASSWORD = 'correct horse battery';
const BLOCKED = 'Blocked: this request came from another website, so it was refused and nothing was changed. Use the planner at its own address, or ask Claude Code to use its access token.';
const JSON_HEADERS = { 'content-type': 'application/json' };

/** An app with one project and one task, plus an owner cookie and an admin token to write with. */
async function setup(trustedProxies?: string[]) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword(PASSWORD);
  const { token } = new ApiTokens(db).create('loop', 'admin');
  const app = createApp({ store, auth, trustedProxies });
  const project_id = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const taskId = store.create({ kind: 'task', project_id, data: { name: 'Original' } }).id;
  const doomed = store.create({ kind: 'task', project_id, data: { name: 'Doomed' } }).id;
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'task'").get() as { n: number };

  const send = (path: string, init: RequestInit, from = '127.0.0.1') =>
    app.request(path, init, { incoming: { socket: { remoteAddress: from } } });
  const login = async (headers: Record<string, string>, from?: string) => {
    const r = await send('/api/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ password: PASSWORD }) }, from);
    return { r, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const tasks = () => count().n;
  const nameOf = (id: string) => store.get(id).data.name;
  return { store, send, login, token, project_id, taskId, doomed, tasks, nameOf };
}

test('a write whose Origin host equals the Host header goes through, over http and https', async () => {
  for (const proto of ['http', 'https'] as const) {
    const s = await setup();
    const h = { host: 'kaiju.example:8080', origin: `${proto}://kaiju.example:8080`, 'x-forwarded-proto': proto };
    const { r, cookie } = await s.login(h);
    assert.equal(r.status, 200, `login over ${proto}`);
    for (const auth of [{ cookie }, { authorization: `Bearer ${s.token}` }] as Record<string, string>[]) {
      const headers = { ...JSON_HEADERS, ...h, ...auth };
      const before = s.tasks();
      const post = await s.send('/api/entities', { method: 'POST', headers, body: JSON.stringify({ kind: 'task', project_id: s.project_id, data: { name: 'Added' } }) });
      assert.equal(post.status, 201, `POST over ${proto}`);
      assert.equal(s.tasks(), before + 1);
      const patch = await s.send(`/api/entities/${s.taskId}`, { method: 'PATCH', headers, body: JSON.stringify({ data: { name: `Renamed ${proto}` } }) });
      assert.equal(patch.status, 200, `PATCH over ${proto}`);
      assert.equal(s.nameOf(s.taskId), `Renamed ${proto}`);
    }
    const del = await s.send(`/api/entities/${s.doomed}?force=1&reason=test+run`, { method: 'DELETE', headers: { ...JSON_HEADERS, ...h, cookie } });
    assert.equal(del.status, 200, `DELETE over ${proto}`);
    assert.throws(() => s.store.get(s.doomed));
  }
});

test('a foreign Origin is refused on login, a cookie write and a bearer-token write, and nothing is stored', async () => {
  const s = await setup();
  const own = { host: 'kaiju.example', origin: 'http://kaiju.example' };
  const { cookie } = await s.login(own);
  assert.ok(cookie, 'the owner can log in from the app itself');
  const evil = { host: 'kaiju.example', origin: 'https://evil.example' };

  const loginAttempt = await s.login(evil);
  assert.equal(loginAttempt.r.status, 403);
  assert.deepEqual(await loginAttempt.r.json(), { error: BLOCKED });
  assert.equal(loginAttempt.cookie, '', 'no session is started');

  for (const auth of [{ cookie }, { authorization: `Bearer ${s.token}` }] as Record<string, string>[]) {
    const headers = { ...JSON_HEADERS, ...evil, ...auth };
    const before = s.tasks();
    for (const [method, path, body] of [
      ['POST', '/api/entities', { kind: 'task', project_id: s.project_id, data: { name: 'Sneaky' } }],
      ['PATCH', `/api/entities/${s.taskId}`, { data: { name: 'Hijacked' } }],
      ['DELETE', `/api/entities/${s.doomed}?force=1&reason=sneaky`, undefined],
    ] as const) {
      const r = await s.send(path, { method, headers, body: body && JSON.stringify(body) });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.deepEqual(await r.json(), { error: BLOCKED });
    }
    assert.equal(s.tasks(), before, 'nothing was added or deleted');
    assert.equal(s.nameOf(s.taskId), 'Original');
    assert.equal(s.nameOf(s.doomed), 'Doomed');
  }
});

test('a GET with a foreign Origin is not blocked by the cross-site check', async () => {
  const s = await setup();
  const { cookie } = await s.login({ host: 'kaiju.example', origin: 'http://kaiju.example' });
  const evil = { host: 'kaiju.example', origin: 'https://evil.example' };
  const r = await s.send(`/api/entities/${s.taskId}`, { headers: { ...evil, cookie } });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).entity.data.name, 'Original');
  const health = await s.send('/api/health', { headers: evil });
  assert.equal(health.status, 200);
});

test('behind a trusted proxy the Origin is compared with x-forwarded-host; from any other address with Host', async () => {
  const PROXY = '10.0.0.2';
  const s = await setup([PROXY]);
  // The proxy talks to the app on its own name and says which name the browser used.
  const viaProxy = { host: 'app.internal:3000', 'x-forwarded-host': 'kaiju.example.com', 'x-forwarded-proto': 'https', origin: 'https://kaiju.example.com' };
  const { r, cookie } = await s.login(viaProxy, PROXY);
  assert.equal(r.status, 200, 'login through the proxy');

  for (const auth of [{ cookie }, { authorization: `Bearer ${s.token}` }] as Record<string, string>[]) {
    const headers = { ...JSON_HEADERS, ...viaProxy, ...auth };
    const ok = await s.send(`/api/entities/${s.taskId}`, { method: 'PATCH', headers, body: JSON.stringify({ data: { name: 'Via proxy' } }) }, PROXY);
    assert.equal(ok.status, 200);
    assert.equal(s.nameOf(s.taskId), 'Via proxy');
    // The same request from a machine that is not the proxy: the forwarded name is not believed.
    for (const from of ['10.0.0.3', '203.0.113.9']) {
      const refused = await s.send(`/api/entities/${s.taskId}`, { method: 'PATCH', headers, body: JSON.stringify({ data: { name: `From ${from}` } }) }, from);
      assert.equal(refused.status, 403, `from ${from}`);
      assert.deepEqual(await refused.json(), { error: BLOCKED });
      assert.equal(s.nameOf(s.taskId), 'Via proxy');
    }
    s.store.update(s.taskId, { data: { name: 'Original' } });
  }
  // A foreign Origin is still refused from the proxy itself.
  const foreign = await s.send(`/api/entities/${s.taskId}`, { method: 'PATCH', headers: { ...JSON_HEADERS, ...viaProxy, origin: 'https://evil.example', cookie }, body: JSON.stringify({ data: { name: 'Hijacked' } }) }, PROXY);
  assert.equal(foreign.status, 403);
  assert.equal(s.nameOf(s.taskId), 'Original');
});
