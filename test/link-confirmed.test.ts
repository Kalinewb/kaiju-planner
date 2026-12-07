// The owner's "confirmed" on a new relationship is true, false, or left out (null too, and it counts as confirmed).
// Anything else is a plain 400 and saves nothing. A token's own rule (only confirmed: true counts) is unchanged.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const SCOPES = ['drafts', 'manager', 'admin', 'full'];
const MESSAGE = 'Nothing was saved: "confirmed" must be true or false, without quotes. Send true if you are sure about this relationship, false to save it as a possible one, or leave it out (it is then saved as confirmed).';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-link-'), 'files') });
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
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  let n = 0;
  const ends = () => ({ project_id: pid, from_id: store.create({ kind: 'feature', project_id: pid, data: { name: `From ${++n}` } }).id, to_id: store.create({ kind: 'feature', project_id: pid, data: { name: `To ${n}` } }).id });
  const saved = () => ({ links: db.prepare('SELECT * FROM links ORDER BY id').all(), history: db.prepare('SELECT * FROM history ORDER BY rowid').all() });
  const stored = (id: string) => db.prepare('SELECT confirmed FROM links WHERE id = ?').get(id) as { confirmed: number };
  return { owner, mkToken, ends, saved, stored };
}

test('you cannot save a relationship with a confirmed value that is not true or false: plain 400, nothing saved', async () => {
  const { owner, ends, saved } = await setup();
  const e = ends();
  const before = saved();
  for (const confirmed of ['false', 'true', '', 'yes', 0, 1, {}, [], [true], [false]]) {
    for (const source of [undefined, 'user', 'ai']) {
      const what = `${JSON.stringify(confirmed)} source ${source}`;
      const r = await owner('POST', '/api/links', { ...e, type: 'related', confirmed, source });
      assert.equal(r.status, 400, what);
      assert.equal(r.json.error, MESSAGE, what);
      assert.deepEqual(saved(), before, what);
    }
  }
});

test('true, false, null and a missing value behave as documented for you', async () => {
  const { owner, ends, stored } = await setup();
  const cases: [string, Record<string, unknown>, number][] = [
    ['true', { confirmed: true }, 1],
    ['false', { confirmed: false }, 0],
    ['null', { confirmed: null }, 1],
    ['missing', {}, 1],
  ];
  for (const [what, extra, want] of cases) {
    const r = await owner('POST', '/api/links', { ...ends(), type: 'related', ...extra });
    assert.equal(r.status, 201, what);
    assert.equal(r.json.confirmed, !!want, what);
    assert.equal(stored(r.json.id).confirmed, want, what);
  }
});

test('a suggestion from you with source "ai" stays unconfirmed even with confirmed: true', async () => {
  const { owner, ends, stored } = await setup();
  const r = await owner('POST', '/api/links', { ...ends(), type: 'related', source: 'ai', confirmed: true });
  assert.equal(r.status, 201);
  assert.equal(r.json.confirmed, false);
  assert.equal(stored(r.json.id).confirmed, 0);
});

test('a token\'s confirmed is unchanged: only true from an admin or full token confirms, and odd values are still saved as possible', async () => {
  const { mkToken, ends, stored } = await setup();
  for (const scope of SCOPES) {
    const as = await mkToken(scope);
    const canConfirm = scope === 'admin' || scope === 'full';
    for (const [confirmed, want] of [[true, canConfirm], [false, false], [null, false], ['false', false], ['true', false], [0, false], [1, false], [{}, false], [[], false]] as [unknown, boolean][]) {
      const what = `${scope} ${JSON.stringify(confirmed)}`;
      const r = await as('POST', '/api/links', { ...ends(), type: 'related', confirmed });
      assert.equal(r.status, 201, what);
      assert.equal(r.json.confirmed, want, what);
      assert.equal(stored(r.json.id).confirmed, want ? 1 : 0, what);
    }
  }
});
