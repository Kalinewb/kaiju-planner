// A relationship with a missing or unknown type, or a note or source that is not usable, is refused in plain words and nothing is saved.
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

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const limiter = new LoginLimiter();
  const app = createApp({ store, auth, trustProxy: true, limiter, filesDir: join(tempDir('kaiju-link-'), 'files') });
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
  const make = (kind: string, name: string) => store.create({ kind, project_id: pid, data: { name } }).id;
  const ends = { project_id: pid, from_id: make('feature', 'Search'), to_id: make('feature', 'Login') };
  const saved = () => ({ links: db.prepare('SELECT * FROM links ORDER BY id').all(), history: db.prepare('SELECT * FROM history ORDER BY rowid').all() });
  return { owner, mkToken, make, ends, saved };
}

test('a missing or unknown relationship type is a plain 400 for you and every token, and saves nothing', async () => {
  const { owner, mkToken, ends, saved } = await setup();
  const callers: [string, typeof owner][] = [['owner', owner]];
  for (const scope of SCOPES) callers.push([scope, await mkToken(scope)]);
  // undefined is left out of the JSON, so it is the missing case. ['related'] would pass a check that turns it into text.
  const types = [undefined, null, {}, 5, ['related'], '', 'banana', 'related_to', 'constructor', 'toString', '__proto__'];
  const before = saved();
  for (const [who, as] of callers) {
    for (const type of types) {
      const what = `${who} ${JSON.stringify(type)}`;
      const r = await as('POST', '/api/links', { ...ends, type });
      assert.equal(r.status, 400, what);
      assert.equal(r.json.error, 'This relationship type is not known. Use "depends_on" (needs) or "related" (is related to).', what);
      assert.deepEqual(saved(), before, what);
    }
  }
});

test('a note that is not text, or an unknown source, is a plain 400 and saves nothing', async () => {
  const { owner, ends, saved } = await setup();
  const before = saved();
  const cases: [Record<string, unknown>, RegExp][] = [
    ...[{}, 5, ['x'], true].map((note): [Record<string, unknown>, RegExp] => [{ note }, /^The note on a relationship must be text\./]),
    ...[{}, 5, ['ai'], '', 'banana'].map((source): [Record<string, unknown>, RegExp] => [{ source }, /^The source of a relationship must be "user" or "ai"\./]),
  ];
  for (const [extra, message] of cases) {
    const what = JSON.stringify(extra);
    const r = await owner('POST', '/api/links', { ...ends, type: 'related', ...extra });
    assert.equal(r.status, 400, what);
    assert.match(r.json.error, message, what);
    assert.deepEqual(saved(), before, what);
  }
});

test('the known types are still saved, and a drafts token only suggests', async () => {
  const { owner, mkToken, make, ends, saved } = await setup();
  const phase = make('phase', 'First release');
  for (const body of [{ ...ends, type: 'depends_on' }, { ...ends, type: 'related', note: null, source: null }, { ...ends, to_id: phase, type: 'phase_feature' }]) {
    const r = await owner('POST', '/api/links', body);
    assert.equal(r.status, 201, body.type);
    assert.equal(r.json.type, body.type);
    assert.equal(r.json.note, '');
    assert.equal(r.json.source, 'user');
    assert.ok(r.json.confirmed, body.type);
  }
  const drafts = await mkToken('drafts');
  const r = await drafts('POST', '/api/links', { project_id: ends.project_id, from_id: ends.to_id, to_id: ends.from_id, type: 'depends_on', note: 'needs it first' });
  assert.equal(r.status, 201);
  assert.ok(!r.json.confirmed);
  assert.equal(r.json.source, 'ai');
  assert.equal(r.json.note, 'needs it first');
  assert.equal(saved().links.length, 4);
});
