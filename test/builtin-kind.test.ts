// A record type named like something every object has ("constructor") is unknown, not a server error.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS, kindDef } from '../shared/schema.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const BUILTINS = ['constructor', 'toString', '__proto__'];
const SCOPES = ['drafts', 'manager', 'admin', 'full'];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const limiter = new LoginLimiter();
  const app = createApp({ store, auth, trustProxy: true, limiter, filesDir: join(tempDir('kaiju-kind-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string) => {
    const { token } = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  };
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM entities').get() as { n: number }).n;
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { store, owner, mkToken, count, pid };
}

test('only real record types have a definition', () => {
  for (const kind of Object.keys(KINDS)) assert.equal(kindDef(kind), KINDS[kind], kind);
  for (const kind of [...BUILTINS, 'hasOwnProperty', 'milestone', '', undefined, null, 5, ['feature']]) assert.equal(kindDef(kind), undefined, String(kind));
});

test('creating a record of a built-in name is a plain 400 for you and every token, and creates nothing', async () => {
  const { owner, mkToken, count, pid } = await setup();
  const callers: [string, typeof owner][] = [['owner', owner]];
  for (const scope of SCOPES) callers.push([scope, await mkToken(scope)]);
  for (const [who, as] of callers) {
    for (const kind of BUILTINS) {
      const before = count();
      const r = await as('POST', '/api/entities', { kind, project_id: pid, data: { name: 'X' } });
      assert.equal(r.status, 400, `${who} ${kind}`);
      assert.equal(r.json.error, `There is no record type called "${kind}". Use one of: ${Object.keys(KINDS).join(', ')}.`, `${who} ${kind}`);
      assert.equal(count(), before, `${who} ${kind}`);
    }
  }
});

test('a missing or very long record type gets a short, plain answer', async () => {
  const { owner, pid } = await setup();
  const none = await owner('POST', '/api/entities', { project_id: pid });
  assert.equal(none.status, 400);
  assert.match(none.json.error, /^No record type was given\. Use one of: project, /);
  const long = await owner('POST', '/api/entities', { kind: 'x'.repeat(5000), project_id: pid });
  assert.equal(long.status, 400);
  assert.ok(long.json.error.length < 300, long.json.error);
});

test('an import file with a row of a built-in name is refused and adds no project', async () => {
  const { store, owner, mkToken, count, pid } = await setup();
  store.create({ kind: 'task', project_id: pid, data: { name: 'T' } });
  const file = store.export(pid);
  const full = await mkToken('full');
  for (const kind of BUILTINS) {
    const bad = { ...file, entities: file.entities.map((e) => (e.kind === 'task' ? { ...e, kind } : e)) };
    for (const as of [owner, full]) {
      const before = count();
      const r = await as('POST', '/api/import', bad);
      assert.equal(r.status, 400, kind);
      assert.equal(r.json.error, 'This file has a kind of record this planner does not know. It may come from a newer Kaiju Planner, so nothing was imported. Update this planner first, then try again.', kind);
      assert.equal(count(), before, kind);
    }
  }
  assert.equal(store.list({ kind: 'project' }).length, 1);
});

test('a real record type is still created', async () => {
  const { owner, mkToken, pid } = await setup();
  for (const as of [owner, await mkToken('drafts')]) {
    const r = await as('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'Dark mode' } });
    assert.equal(r.status, 201);
    assert.equal(r.json.kind, 'feature');
  }
});
