// A new record's status that is not text is a plain 400 and writes nothing, never a server error.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store, HttpError } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const MESSAGE = 'The status must be written as text, such as "Open". Nothing was created.';
const BAD: unknown[] = [{}, [], 5, true];
const DATA: Record<string, Record<string, string>> = {
  doc: { name: 'D' }, qa: { name: 'Q' }, page: { name: 'P' }, shot: { name: 'S' }, feature: { name: 'F' }, issue: { name: 'I' },
};

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-cs-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null, cookie: r.headers.get('set-cookie') };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string) => {
    const { token } = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  };
  const n = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { store, owner, mkToken, n, pid };
}

test('a status that is not text is refused with a plain 400 and nothing is written', async () => {
  const { owner, mkToken, n, pid } = await setup();
  const callers: [string, typeof owner][] = [['owner', owner], ['admin', await mkToken('admin')], ['full', await mkToken('full')]];
  for (const [who, as] of callers) for (const kind of Object.keys(DATA)) for (const status of BAD) {
    const e0 = n('entities'), h0 = n('history');
    const r = await as('POST', '/api/entities', { kind, project_id: pid, data: DATA[kind], status });
    const tag = `${who} ${kind} ${JSON.stringify(status)}`;
    assert.equal(r.status, 400, tag);
    assert.equal(r.json.error, MESSAGE, tag);
    assert.equal(n('entities'), e0, tag);
    assert.equal(n('history'), h0, tag);
  }
});

test('a status left out or null keeps the default, and a valid text status still works', async () => {
  const { owner, pid } = await setup();
  for (const kind of Object.keys(DATA)) {
    const first = KINDS[kind].statuses?.[0] ?? '';
    for (const body of [{}, { status: null }]) {
      const r = await owner('POST', '/api/entities', { kind, project_id: pid, data: DATA[kind], ...body });
      assert.equal(r.status, 201, kind);
      assert.equal(r.json.status, first, kind);
    }
  }
  const ok = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: DATA.issue, status: KINDS.issue.statuses![1] });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.status, KINDS.issue.statuses![1]);
  const bad = await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: DATA.issue, status: 'Nope' });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, `"Nope" is not a status for an issue. Use one of: ${KINDS.issue.statuses!.join(', ')}. Nothing was changed.`);
});

test('store.create with a status that is not text throws a 400 HttpError', async () => {
  const { store, pid } = await setup();
  for (const kind of Object.keys(DATA)) for (const status of BAD) {
    assert.throws(() => store.create({ kind, project_id: pid, data: DATA[kind], status: status as string }), (e: unknown) => e instanceof HttpError && e.status === 400 && e.message === MESSAGE, kind);
  }
});
