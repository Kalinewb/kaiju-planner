// POST /api/bulk: one checklist or design page that create refuses stops the whole import. The reply names it, says why and that nothing was saved.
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

const rows = (db: ReturnType<typeof openDb>) =>
  Object.fromEntries(['entities', 'links', 'history'].map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));

const CASES = [
  { name: 'a checklist with a check over 500 characters', body: { qa: [{ name: 'Fine list', items: ['ok'] }, { name: 'Login list', items: ['ok', 'x'.repeat(501)] }] },
    names: ['Test checklist "Login list" (qa[1])', 'Check 2 is longer than 500 characters.'] },
  { name: 'a checklist with more than 300 checks', body: { qa: [{ name: 'Huge list', items: Array.from({ length: 301 }, (_, i) => `Check ${i}`) }] },
    names: ['"Huge list" (qa[0])', '300'] },
  { name: 'a design page with an unknown element type', body: { pages: [{ name: 'Home', elements: [{ type: 'button' }] }, { name: 'Broken page', elements: [{ type: 'button' }, { type: 'x' }] }] },
    names: ['"Broken page" (pages[1])', 'Element 2: unknown type "x".'] },
];

for (const dry_run of [false, true]) {
  for (const c of CASES) {
    test(`${c.name} stops ${dry_run ? 'a preview' : 'an import'}, is named, and nothing is saved`, async () => {
      const { db, owner } = await setup();
      const before = rows(db);
      const r = await owner('POST', '/api/bulk', { project: { name: 'Fresh project' }, features: [{ name: 'Same request feature' }], ...c.body, dry_run });
      assert.equal(r.status, 400, r.text);
      for (const n of c.names) assert.ok(r.json.error.includes(n), `${n} missing from: ${r.json.error}`);
      assert.match(r.json.error, /Nothing was saved|nothing was saved/);
      assert.match(r.json.error, dry_run ? /preview stopped/ : /import stopped/);
      assert.match(r.json.error, /Fix that item and send everything again\.$/);
      assert.deepEqual(rows(db), before);
      const names = (db.prepare('SELECT title FROM entities').all() as any[]).map((x) => x.title);
      assert.ok(!names.includes('Fresh project') && !names.includes('Same request feature'));
    });
  }
}

test('an unexpected error while creating a checklist stays a generic 500 and its text is not shown', async () => {
  const { db, store, owner } = await setup();
  const before = rows(db);
  const real = store.create.bind(store);
  store.create = ((input: any) => { if (input.kind === 'qa') throw new Error('SQLITE_SECRET internal detail'); return real(input); }) as typeof store.create;
  const origErr = console.error; console.error = () => {};
  try {
    const r = await owner('POST', '/api/bulk', { project: { name: 'P' }, qa: [{ name: 'List', items: ['a'] }] });
    assert.equal(r.status, 500);
    assert.ok(!r.text.includes('SQLITE_SECRET') && !r.text.includes('List'));
    assert.deepEqual(rows(db), before);
  } finally { console.error = origErr; }
});
