// POST /api/bulk: at most 500 items per import (links count), and the project refusals. A refusal adds nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  return { db, store, owner };
}

// Every row an import can add, projects included.
const rows = (db: ReturnType<typeof openDb>) =>
  Object.fromEntries(['entities', 'links', 'history'].map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));

/** `total` items in all: `links` of them relationships between features, the rest features. */
function content(total: number, links = 0) {
  const features = Array.from({ length: total - links }, (_, i) => ({ name: `Feature ${i}` }));
  const ls = Array.from({ length: links }, (_, i) => ({ from: `Feature ${i + 1}`, to: `Feature ${i}`, type: 'related' }));
  return links ? { features, links: ls } : { features };
}

const TOO_MANY = (n: number) => `Too many items (${n}). Send at most 500 per import and split the rest.`;

for (const dry_run of [false, true]) {
  const how = dry_run ? 'a preview' : 'an import';

  test(`500 items are accepted in ${how}`, async () => {
    const { db, owner } = await setup();
    const before = rows(db);
    const r = await owner('POST', '/api/bulk', { project: { name: 'Big' }, ...content(500), dry_run });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.created.filter((c: any) => c.kind === 'feature').length, 500);
    if (dry_run) assert.deepEqual(rows(db), before);
    else assert.ok(rows(db).entities >= before.entities + 501);
  });

  test(`501 items are refused in ${how}, and nothing is added`, async () => {
    const { db, store, owner } = await setup();
    const existing = store.create({ kind: 'project', data: { name: 'Existing' } }).id;
    for (const target of [{ project: { name: 'Big' } }, { project_id: existing }]) {
      const before = rows(db);
      const r = await owner('POST', '/api/bulk', { ...target, ...content(501), dry_run });
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.error, TOO_MANY(501));
      assert.deepEqual(rows(db), before);
      assert.equal(store.list({ kind: 'project' }).length, 1);
    }
  });

  test(`links count toward the total in ${how}`, async () => {
    const { db, owner } = await setup();
    const ok = await owner('POST', '/api/bulk', { project: { name: 'Fits' }, ...content(500, 100), dry_run });
    assert.equal(ok.status, 200, ok.text);
    const before = rows(db);
    const r = await owner('POST', '/api/bulk', { project: { name: 'Over' }, ...content(501, 100), dry_run });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error, TOO_MANY(501));
    assert.deepEqual(rows(db), before);
    // 400 features alone fit; 101 links on top do not.
    const r2 = await owner('POST', '/api/bulk', { project: { name: 'Over 2' }, ...content(501, 101), dry_run });
    assert.equal(r2.status, 400, r2.text);
    assert.equal(r2.json.error, TOO_MANY(501));
    assert.deepEqual(rows(db), before);
  });

  test(`project refusals in ${how} are in the route's own words and add nothing`, async () => {
    const { db, store, owner } = await setup();
    const existing = store.create({ kind: 'project', data: { name: 'Existing' } }).id;
    const before = rows(db);
    const cases: [string, any, RegExp][] = [
      ['both', { project: { name: 'New' }, project_id: existing }, /Provide either "project" or "project_id", not both\./],
      ['neither', {}, /Provide "project_id" \(existing project\) or "project" \(a new one\)\./],
      ['no name', { project: {} }, /The new project needs a name\./],
      ['blank name', { project: { name: '   ' } }, /The new project needs a name\./],
    ];
    for (const [what, target, msg] of cases) {
      const r = await owner('POST', '/api/bulk', { ...target, ...content(3, 1), dry_run });
      assert.equal(r.status, 400, `${what}: ${r.text}`);
      assert.match(r.json.error, msg, what);
      assert.deepEqual(rows(db), before, what);
      assert.equal(store.list({ kind: 'project' }).length, 1, what);
      assert.equal(store.list({ project_id: existing }).length, 0, what);
    }
  });
}
